package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var repoPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$`)
var revisionPattern = regexp.MustCompile(`^[a-f0-9]{40}$`)
var aliasCharacters = regexp.MustCompile(`[^a-z0-9]+`)
var chatArchitectures = map[string]bool{
	"Qwen2ForCausalLM": true, "Qwen3ForCausalLM": true,
	"LlamaForCausalLM": true, "MistralForCausalLM": true,
	"GemmaForCausalLM": true, "Gemma2ForCausalLM": true,
	"Phi3ForCausalLM": true,
}

type hubDetails struct {
	Downloads int64  `json:"downloads"`
	Library   string `json:"library_name"`
	ID        string `json:"id"`
	SHA       string `json:"sha"`
	Gated     any    `json:"gated"`
	Private   bool   `json:"private"`
	Pipeline  string `json:"pipeline_tag"`
	Card      struct {
		License string `json:"license"`
	} `json:"cardData"`
	Safetensors struct {
		Total int64 `json:"total"`
	} `json:"safetensors"`
	Siblings []struct {
		Name string `json:"rfilename"`
		Size int64  `json:"size"`
	} `json:"siblings"`
}
type modelConfig struct {
	AlternativeQuantization any            `json:"quantization"`
	Architectures           []string       `json:"architectures"`
	AutoMap                 map[string]any `json:"auto_map"`
	Quantization            any            `json:"quantization_config"`
	Context                 int            `json:"max_position_embeddings"`
}

func resolvedID(repo string) string {
	_, name, _ := strings.Cut(repo, "/")
	name = strings.Trim(aliasCharacters.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(name) > 42 {
		name = strings.TrimRight(name[:42], "-")
	}
	hash := sha256.Sum256([]byte(repo))
	return fmt.Sprintf("%s-%x", name, hash[:4])
}

func validResolvedRecipe(r Recipe, intel bool) bool {
	if !repoPattern.MatchString(r.HFRepo) || r.Model != r.HFRepo || r.ID != resolvedID(r.HFRepo) || !revisionPattern.MatchString(r.Revision) {
		return false
	}
	if r.RAM < 1024 || r.RAM > 1<<20 || r.Disk < 1024 || r.Disk > 1<<22 || r.VRAM < 0 || r.VRAM > 1<<20 || r.Context < 0 || r.Context > 4096 {
		return false
	}
	if !intel && r.Engine == "image" {
		return r.Context == 0 && hasCapability(r, "text-to-image") && hasCapability(r, "image-to-image")
	}
	return r.Context > 0 && ((intel && r.Engine == "openvino" && strings.HasPrefix(r.HFRepo, "OpenVINO/") && hasCapability(r, "chat")) || (!intel && r.Engine == "vllm"))
}

type hubFetchError struct {
	message string
	retry   time.Duration
}

func (e *hubFetchError) Error() string { return e.message }

var hubResetDelay = regexp.MustCompile(`(?:^|;)\s*t=([0-9]+)`)

func hubRetryDelay(header http.Header) time.Duration {
	seconds, _ := strconv.Atoi(header.Get("Retry-After"))
	if seconds <= 0 {
		if date, err := http.ParseTime(header.Get("Retry-After")); err == nil {
			seconds = int(time.Until(date).Seconds()) + 1
		}
	}
	if seconds <= 0 {
		if match := hubResetDelay.FindStringSubmatch(header.Get("RateLimit")); len(match) > 1 {
			seconds, _ = strconv.Atoi(match[1])
			seconds++
		}
	}
	if seconds <= 0 {
		seconds = 60
	}
	return time.Duration(min(seconds, 600)) * time.Second
}

func (a *App) hubJSON(ctx context.Context, target string, out any) error {
	req, _ := http.NewRequestWithContext(ctx, "GET", target, nil)
	resp, err := a.client.Do(req)
	if err != nil {
		return &hubFetchError{"Hugging Face is temporarily unavailable", 10 * time.Second}
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		switch resp.StatusCode {
		case 401, 403:
			return errors.New("This model requires Hugging Face credentials or access approval.")
		case 404:
			return errors.New("The required model configuration was not found. This repository may use another weight format or pipeline.")
		case 429:
			return &hubFetchError{"Hugging Face rate limit reached. The scan will retry.", hubRetryDelay(resp.Header)}
		default:
			return &hubFetchError{"Hugging Face is temporarily unavailable. Try checking this model again later.", 10 * time.Second}
		}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20+1))
	if err != nil || len(data) > 2<<20 || json.Unmarshal(data, out) != nil {
		return errors.New("Invalid or oversized Hugging Face metadata")
	}
	return nil
}

func buildRecipe(meta hubDetails, cfg modelConfig, intel bool) (Recipe, error) {
	fail := func(message string) (Recipe, error) { return Recipe{}, errors.New(message) }
	if !repoPattern.MatchString(meta.ID) || !revisionPattern.MatchString(meta.SHA) || meta.Private || (meta.Gated != nil && meta.Gated != false) {
		return fail("This model requires Hugging Face access approval.")
	}
	if len(cfg.AutoMap) > 0 {
		return fail("This model requires repository code; no reviewed runtime is available.")
	}
	if quantization, ok := cfg.Quantization.(map[string]any); ok && !intel {
		algorithm, _ := quantization["quant_algo"].(string)
		method, _ := quantization["quant_method"].(string)
		if strings.EqualFold(algorithm, "NVFP4") || strings.EqualFold(method, "modelopt_fp4") {
			return fail("NVFP4 requires a Blackwell-compatible inference runtime. This store does not provide an NVFP4 recipe yet; model memory must also fit the GPU.")
		}
	}
	if len(cfg.Architectures) != 1 {
		return fail("The model architecture is not supported by a shared recipe yet.")
	}
	arch := cfg.Architectures[0]
	chat, whisper := chatArchitectures[arch], arch == "WhisperForConditionalGeneration"
	if chat && meta.Pipeline != "" && meta.Pipeline != "text-generation" && meta.Pipeline != "conversational" {
		return fail("The model task is not chat. Embeddings, rerankers and other tasks need their own runtime recipe.")
	}
	if !intel && (meta.Library == "mlx" || cfg.AlternativeQuantization != nil) {
		return fail("MLX and alternative quantization layouts need a different runtime recipe.")
	}
	if !chat && !whisper {
		return fail("The model architecture is not supported by a shared recipe yet.")
	}
	files := map[string]int64{}
	weights := int64(0)
	for _, f := range meta.Siblings {
		if f.Size < 0 || f.Size > 1<<42 {
			return fail("Invalid model file size.")
		}
		files[f.Name] = f.Size
		if strings.HasSuffix(f.Name, ".safetensors") && !strings.Contains(f.Name, "/") {
			weights += f.Size
		}
	}
	if _, ok := files["adapter_config.json"]; ok {
		return fail("This is an adapter. Install its base model with an adapter runtime first.")
	}
	r := Recipe{ID: resolvedID(meta.ID), Title: strings.SplitN(meta.ID, "/", 2)[1], Model: meta.ID, HFRepo: meta.ID, Revision: meta.SHA, Context: 2048, License: meta.Card.License, Maturity: "experimental", Capabilities: []string{"chat"}}
	if r.License == "" {
		r.License = "See model card"
	}
	if intel {
		if !strings.HasPrefix(meta.ID, "OpenVINO/") || !chat {
			return fail("Intel chat currently uses preconverted OpenVINO models. Search for OpenVINO/Qwen, Llama, or Phi.")
		}
		weights = 0
		for _, name := range []string{"openvino_model.xml", "openvino_model.bin", "openvino_tokenizer.xml", "openvino_tokenizer.bin", "openvino_detokenizer.xml", "openvino_detokenizer.bin"} {
			size, ok := files[name]
			if !ok || size <= 0 {
				return fail("The OpenVINO model or tokenizer files are incomplete.")
			}
			weights += size
		}
		r.Engine = "openvino"
		r.RAM = int((weights*2+(1<<20)-1)>>20) + 2048
		r.Disk = int((weights*2+(1<<20)-1)>>20) + 2048
		r.Description = "Shared OpenVINO chat recipe using the Intel GPU and system memory."
	} else {
		if weights == 0 || meta.Safetensors.Total <= 0 || meta.Safetensors.Total > 500_000_000_000 {
			return fail("A complete safetensors model is required; GGUF, adapters, and pickle weights need other runtimes.")
		}
		// Packed safetensors parameter counts are not the original parameter count.
		// Reserve from the actual packed bytes for supported 4-bit formats.
		runtimeWeights := meta.Safetensors.Total * 2
		if cfg.Quantization != nil {
			q, ok := cfg.Quantization.(map[string]any)
			method, _ := q["quant_method"].(string)
			bits, _ := q["bits"].(float64)
			group, _ := q["group_size"].(float64)
			if !ok || !chat || (method != "awq" && method != "gptq") || bits != 4 || (group != 32 && group != 64 && group != 128) {
				return fail("This runtime supports AWQ and GPTQ 4-bit safetensors with group size 32, 64 or 128. Other quantization formats need another recipe.")
			}
			if method == "awq" {
				v, _ := q["version"].(string)
				zeroPoint, _ := q["zero_point"].(bool)
				if !strings.EqualFold(v, "gemm") || !zeroPoint {
					return fail("Only AWQ GEMM with zero points is supported by this recipe.")
				}
			} else if format, _ := q["checkpoint_format"].(string); format != "" && format != "gptq" {
				return fail("This GPTQ checkpoint format needs a different runtime.")
			}
			runtimeWeights = weights
		}
		if runtimeWeights > weights {
			weights = runtimeWeights
		}
		r.Engine = "vllm"
		r.VRAM = int((runtimeWeights*12/10+(1<<20)-1)>>20) + 2048
		r.RAM = int((runtimeWeights+(1<<20)-1)>>20) + 3072
		r.Disk = int((weights*2+(1<<20)-1)>>20) + 45000
		r.Description = "Shared vLLM recipe with a pinned revision and bounded context. Supports float16, AWQ and GPTQ 4-bit safetensors."
		if whisper {
			r.Capabilities = []string{"transcription"}
			r.Context = 448
			r.VRAM = int((runtimeWeights*12/10)>>20) + 1024
		}
	}
	if cfg.Context > 0 && cfg.Context < r.Context {
		r.Context = cfg.Context
	}
	if !validResolvedRecipe(r, intel) {
		return fail("The model's resource requirements are outside the supported range.")
	}
	return r, nil
}

func (a *App) resolveHub(w http.ResponseWriter, req *http.Request) {
	var body struct {
		Repo string `json:"repo_id"`
	}
	if err := readJSON(w, req, &body); err != nil || !repoPattern.MatchString(body.Repo) {
		apiError(w, 400, errors.New("invalid Hugging Face repository"))
		return
	}
	r, err := a.resolveRepository(req.Context(), body.Repo, nativeBackend())
	if err != nil {
		apiError(w, 422, err)
		return
	}
	jsonReply(w, 200, map[string]any{"recipe": r})
}

func (a *App) resolveRepository(ctx context.Context, repo string, intel bool) (Recipe, error) {
	if !repoPattern.MatchString(repo) {
		return Recipe{}, errors.New("invalid Hugging Face repository")
	}
	for _, r := range a.manager.catalog.all() {
		if r.HFRepo == repo {
			return r, nil
		}
	}
	var meta hubDetails
	if err := a.hubJSON(ctx, "https://huggingface.co/api/models/"+repo+"?blobs=true", &meta); err != nil {
		return Recipe{}, err
	}
	if meta.ID != repo || !revisionPattern.MatchString(meta.SHA) {
		return Recipe{}, errors.New("invalid model identity or revision")
	}
	if meta.Private || (meta.Gated != nil && meta.Gated != false) {
		return Recipe{}, errors.New("This model requires Hugging Face access approval.")
	}
	base := "https://huggingface.co/" + repo + "/resolve/" + url.PathEscape(meta.SHA) + "/"
	var r Recipe
	var err error
	imageModel := false
	for _, file := range meta.Siblings {
		if file.Name == "model_index.json" {
			imageModel = true
		}
	}
	if imageModel {
		var index map[string]json.RawMessage
		if err = a.hubJSON(ctx, base+"model_index.json", &index); err == nil {
			r, err = buildImageRecipe(meta, index, intel)
		}
	} else {
		var cfg modelConfig
		if err = a.hubJSON(ctx, base+"config.json", &cfg); err == nil {
			r, err = buildRecipe(meta, cfg, intel)
		}
	}
	if err == nil && !imageModel {
		err = a.validateRepositoryFiles(ctx, meta, r, intel)
	}
	if err != nil {
		return Recipe{}, err
	}
	r.Maturity = "compatible"
	if err = a.manager.catalog.add(r); err != nil {
		return Recipe{}, err
	}
	_ = a.manager.catalog.updateDownloads(map[string]int64{repo: meta.Downloads})
	r, _ = a.manager.recipeByID(r.ID)
	return r, nil
}
