package main

import (
	"encoding/json"
	"errors"
	"strings"
)

// Component classes are provided by the packaged runtime, never by Hub code.
var imageComponents = map[string][]string{
	"unet":              {"diffusers/UNet2DConditionModel"},
	"vae":               {"diffusers/AutoencoderKL"},
	"text_encoder":      {"transformers/CLIPTextModel"},
	"text_encoder_2":    {"transformers/CLIPTextModelWithProjection"},
	"tokenizer":         {"transformers/CLIPTokenizer", "transformers/CLIPTokenizerFast"},
	"tokenizer_2":       {"transformers/CLIPTokenizer", "transformers/CLIPTokenizerFast"},
	"safety_checker":    {"stable_diffusion/StableDiffusionSafetyChecker"},
	"feature_extractor": {"transformers/CLIPFeatureExtractor", "transformers/CLIPImageProcessor"},
	"scheduler":         {"diffusers/DDIMScheduler", "diffusers/DDPMScheduler", "diffusers/PNDMScheduler", "diffusers/LMSDiscreteScheduler", "diffusers/EulerDiscreteScheduler", "diffusers/EulerAncestralDiscreteScheduler", "diffusers/DPMSolverMultistepScheduler", "diffusers/DPMSolverSinglestepScheduler", "diffusers/DEISMultistepScheduler", "diffusers/UniPCMultistepScheduler", "diffusers/HeunDiscreteScheduler"},
}

func buildImageRecipe(meta hubDetails, index map[string]json.RawMessage, intel bool) (Recipe, error) {
	fail := func(message string) (Recipe, error) { return Recipe{}, errors.New(message) }
	if intel {
		return fail("The Intel runtime does not have an image generation engine yet.")
	}
	if !repoPattern.MatchString(meta.ID) || !revisionPattern.MatchString(meta.SHA) || meta.Private || (meta.Gated != nil && meta.Gated != false) {
		return fail("This model requires Hugging Face access approval.")
	}
	var class string
	json.Unmarshal(index["_class_name"], &class)
	if class != "StableDiffusionPipeline" && class != "StableDiffusionXLPipeline" {
		return fail("Shared image recipes support Stable Diffusion and SDXL Diffusers pipelines. Other pipelines, adapters and single-file checkpoints need another recipe.")
	}
	components := map[string]bool{}
	for key, raw := range index {
		if key == "auto_map" || key == "custom_pipeline" || key == "_module" {
			return fail("Custom image pipeline code is not supported.")
		}
		if len(raw) == 0 || raw[0] != '[' {
			continue
		}
		var pair []*string
		if json.Unmarshal(raw, &pair) != nil || len(pair) != 2 {
			return fail("Invalid image pipeline component.")
		}
		if pair[0] == nil && pair[1] == nil {
			continue
		}
		if pair[0] == nil || pair[1] == nil || !contains(imageComponents[key], *pair[0]+"/"+*pair[1]) {
			return fail("The image pipeline uses a component not provided by the packaged runtime.")
		}
		components[key] = true
	}
	required := []string{"unet", "vae", "text_encoder", "tokenizer", "scheduler"}
	if class == "StableDiffusionXLPipeline" {
		required = append(required, "text_encoder_2", "tokenizer_2")
	}
	for _, key := range required {
		if !components[key] {
			return fail("The image pipeline is missing a required component.")
		}
	}
	files := map[string]int64{}
	for _, file := range meta.Siblings {
		if file.Size < 0 || file.Size > 1<<42 {
			return fail("Invalid model file size.")
		}
		files[file.Name] = file.Size
	}
	weights, largest := int64(0), int64(0)
	for _, component := range []string{"unet", "vae", "text_encoder", "text_encoder_2", "safety_checker"} {
		if !components[component] {
			continue
		}
		name := "model.fp16.safetensors"
		if component == "unet" || component == "vae" {
			name = "diffusion_pytorch_model.fp16.safetensors"
		}
		size := files[component+"/"+name]
		if size <= 0 || files[component+"/config.json"] <= 0 {
			return fail("A complete Diffusers pipeline with FP16 safetensors components is required.")
		}
		weights += size
		largest = max(largest, size)
	}
	if files["scheduler/scheduler_config.json"] <= 0 {
		return fail("The image scheduler configuration is missing.")
	}
	for _, key := range []string{"tokenizer", "tokenizer_2"} {
		if components[key] && (files[key+"/tokenizer_config.json"] <= 0 || files[key+"/vocab.json"] <= 0 || files[key+"/merges.txt"] <= 0) {
			return fail("The image tokenizer files are incomplete.")
		}
	}
	license := meta.Card.License
	if license == "" {
		license = "See model card"
	}
	r := Recipe{ID: resolvedID(meta.ID), Title: strings.SplitN(meta.ID, "/", 2)[1], Engine: "image", Model: meta.ID, HFRepo: meta.ID, Revision: meta.SHA,
		Capabilities: []string{"text-to-image", "image-to-image"}, VRAM: max(6144, int((largest*12/10+(1<<20)-1)>>20)+1536), RAM: int((weights*2+(1<<20)-1)>>20) + 2048,
		Disk: int((weights*2+(1<<20)-1)>>20) + 35000, License: license, Maturity: "experimental",
		Description: "Stable Diffusion / SDXL Diffusers recipe with FP16 safetensors, CPU offload, and bounded 512 px generation."}
	if !validResolvedRecipe(r, false) {
		return fail("The model's resource requirements are outside the supported range.")
	}
	return r, nil
}
