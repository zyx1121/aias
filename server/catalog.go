package main

// Recipes are reviewed deployment instructions. Hub metadata is never executable configuration.
type Recipe struct {
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	Engine       string   `json:"engine"`
	Model        string   `json:"model"`
	HFRepo       string   `json:"hf_repo"`
	Revision     string   `json:"revision,omitempty"`
	Capabilities []string `json:"capabilities"`
	VRAM         int      `json:"vram_mib"`
	RAM          int      `json:"ram_mib"`
	Disk         int      `json:"disk_mib"`
	Context      int      `json:"context"`
	License      string   `json:"license"`
	Description  string   `json:"description"`
	Maturity     string   `json:"maturity"`
}

var recipes = []Recipe{
	{"qwen35", "Qwen3.5 4B", "ollama", "qwen3.5:4b", "Qwen/Qwen3.5-4B", "", []string{"chat", "vision"}, 4608, 6144, 16000, 4096, "Apache-2.0", "A compact multimodal assistant, distributed by Ollama in quantized form.", "experimental"},
	{"qwen35-small", "Qwen3.5 0.8B", "vllm", "Qwen/Qwen3.5-0.8B", "Qwen/Qwen3.5-0.8B", "2fc06364715b967f1860aea9cf38778875588b17", []string{"chat", "vision"}, 4096, 6144, 48000, 2048, "Apache-2.0", "A small multimodal model served with vLLM.", "experimental"},
	{"qwen3", "Qwen3 0.6B", "vllm", "Qwen/Qwen3-0.6B", "Qwen/Qwen3-0.6B", "c1899de289a04d12100db370d81485cdf75e47ca", []string{"chat"}, 3072, 4096, 48000, 2048, "Apache-2.0", "A lightweight chat model for concurrent deployments.", "experimental"},
	{"sd-turbo", "SD Turbo", "image", "stabilityai/sd-turbo", "stabilityai/sd-turbo", "b261bac6fd2cf515557d5d0707481eafa0485ec2", []string{"text-to-image", "image-to-image"}, 6144, 8192, 35000, 0, "Stability AI license (see model card)", "Fast 512 px images and image variations. Review the model license.", "experimental"},
	{"whisper", "Whisper large v3", "vllm", "openai/whisper-large-v3", "openai/whisper-large-v3", "06f233fe06e710322aca913c1bc4249a0d71fce1", []string{"transcription"}, 4300, 6144, 50000, 448, "MIT", "Speech recognition with timestamps.", "experimental"},
	{"musicgen", "MusicGen medium", "audio", "facebook/musicgen-medium", "facebook/musicgen-medium", "d3bd7b00761b78ad7a8a05145ee31e7832e9916c", []string{"music"}, 4740, 6144, 40000, 0, "CC-BY-NC-4.0", "Generate up to 30 seconds of music from a text prompt.", "experimental"},
	{"audiogen", "AudioGen medium", "audio", "facebook/audiogen-medium", "facebook/audiogen-medium", "1277dd7dfd8fa57a205a70acc5de0ee90804502f", []string{"sound-effects"}, 5570, 6144, 45000, 0, "CC-BY-NC-4.0", "Generate sound effects from a text prompt.", "experimental"},
	{"diarization", "Nemotron diarization", "nemo", "nvidia/Nemotron-3-Diarization", "nvidia/Nemotron-3-Diarization", "f667ed73aee57d40cc39428eb768b4fd87a0a29e", []string{"diarization"}, 1300, 4096, 45000, 0, "OpenMDW-1.1", "Identify speakers in an audio recording.", "experimental"},
}

func recipeByID(id string) (Recipe, bool) {
	for _, r := range recipes {
		if r.ID == id {
			return r, true
		}
	}
	return Recipe{}, false
}

func hasCapability(r Recipe, capability string) bool {
	for _, c := range r.Capabilities {
		if c == capability {
			return true
		}
	}
	return false
}
