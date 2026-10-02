package main

import "strings"

var officialPublishers = []string{"Qwen", "nvidia", "meta-llama", "facebook", "mistralai", "google", "microsoft", "deepseek-ai", "stabilityai", "openai", "HuggingFaceTB"}

func officialRepository(id string) bool {
	owner, _, _ := strings.Cut(id, "/")
	for _, publisher := range officialPublishers {
		if owner == publisher {
			return true
		}
	}
	return false
}

// Listing metadata can establish a rejection, never a runnable recipe.
// Full artifact validation remains the only way into the prepared catalog.
func hubCompatibilityCode(row map[string]any, intel bool) string {
	id, _ := row["id"].(string)
	if gated := row["gated"]; gated != nil && gated != false && gated != "false" {
		return "requires-license"
	}
	if intel && !strings.HasPrefix(id, "OpenVINO/") {
		return "requires-openvino"
	}
	library, _ := row["library_name"].(string)
	if library == "gguf" || library == "mlx" || library == "peft" {
		return "unsupported-format"
	}
	if !officialRepository(id) {
		return ""
	}
	tags, _ := row["tags"].([]any)
	for _, value := range tags {
		if tag, ok := value.(string); ok && strings.EqualFold(tag, "nvfp4") {
			return "requires-nvfp4"
		}
	}
	config, _ := row["config"].(map[string]any)
	quantization, _ := config["quantization_config"].(map[string]any)
	if method, _ := quantization["quant_method"].(string); method != "" && method != "awq" && method != "gptq" {
		return "unsupported-quantization"
	}
	if architecture, ok := config["architectures"].([]any); ok && len(architecture) == 1 {
		name, _ := architecture[0].(string)
		if name != "" && !chatArchitectures[name] && name != "WhisperForConditionalGeneration" {
			return "unsupported-architecture"
		}
	}
	return ""
}
