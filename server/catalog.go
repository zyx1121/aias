package main

import (
	_ "embed"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

//go:embed catalog-extra.json
var extraCatalog []byte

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

// Each node owns its resolved catalog. Immutable revisions survive restarts.
type Catalog struct {
	mu         sync.RWMutex
	path       string
	entries    map[string]Recipe
	popularity map[string]int64
}

func newCatalog(dir string, intel bool) (*Catalog, error) {
	c := &Catalog{path: filepath.Join(dir, "recipes.json"), entries: map[string]Recipe{}, popularity: map[string]int64{}}
	if data, err := os.ReadFile(filepath.Join(dir, "catalog-popularity.json")); err == nil && len(data) <= 2<<20 {
		var saved map[string]int64
		if json.Unmarshal(data, &saved) == nil {
			for repo, downloads := range saved {
				if repoPattern.MatchString(repo) && downloads >= 0 {
					c.popularity[repo] = downloads
				}
			}
		}
	}
	seeds := recipes
	if intel {
		seeds = intelRecipes
	}
	for _, r := range seeds {
		c.entries[r.ID] = r
	}
	var extra []Recipe
	if err := json.Unmarshal(extraCatalog, &extra); err != nil {
		return nil, err
	}
	for _, r := range extra {
		if validResolvedRecipe(r, intel) {
			c.entries[r.ID] = r
		}
	}
	data, err := os.ReadFile(c.path)
	if err == nil {
		var saved []Recipe
		if err = json.Unmarshal(data, &saved); err != nil {
			return nil, err
		}
		for _, r := range saved {
			if validResolvedRecipe(r, intel) {
				if curated, ok := c.entries[r.ID]; ok && curated.Revision == r.Revision && curated.Maturity == "verified" {
					r.Maturity = "verified"
				}
				c.entries[r.ID] = r
			}
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return c, nil
}
func (c *Catalog) get(id string) (Recipe, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	r, ok := c.entries[id]
	return r, ok
}
func (c *Catalog) all() []Recipe {
	c.mu.RLock()
	defer c.mu.RUnlock()
	rows := make([]Recipe, 0, len(c.entries))
	for _, r := range c.entries {
		rows = append(rows, r)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Title < rows[j].Title })
	return rows
}
func (c *Catalog) add(r Recipe) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	// Re-resolving a model never changes a deployed revision or its reservation.
	if _, exists := c.entries[r.ID]; exists {
		return nil
	}
	rows := make([]Recipe, 0, len(c.entries)+1)
	for _, old := range c.entries {
		rows = append(rows, old)
	}
	rows = append(rows, r)
	data, err := json.MarshalIndent(rows, "", "  ")
	if err != nil {
		return err
	}
	if err = os.WriteFile(c.path+".tmp", data, 0600); err != nil {
		return err
	}
	if err = os.Rename(c.path+".tmp", c.path); err != nil {
		return err
	}
	c.entries[r.ID] = r
	return nil
}
func (m *Manager) recipeByID(id string) (Recipe, bool) { return m.catalog.get(id) }

func (c *Catalog) downloads() map[string]int64 {
	c.mu.RLock()
	defer c.mu.RUnlock()
	result := make(map[string]int64, len(c.popularity))
	for repo, downloads := range c.popularity {
		result[repo] = downloads
	}
	return result
}

// Popularity is mutable browsing metadata, separate from pinned recipes.
func (c *Catalog) updateDownloads(values map[string]int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.popularity == nil {
		c.popularity = map[string]int64{}
	}
	known := map[string]bool{}
	for _, recipe := range c.entries {
		known[recipe.HFRepo] = true
	}
	changed := false
	for repo, downloads := range values {
		if previous, exists := c.popularity[repo]; known[repo] && downloads >= 0 && (!exists || previous != downloads) {
			c.popularity[repo] = downloads
			changed = true
		}
	}
	if !changed {
		return nil
	}
	data, err := json.Marshal(c.popularity)
	if err != nil {
		return err
	}
	path := filepath.Join(filepath.Dir(c.path), "catalog-popularity.json")
	if err = os.WriteFile(path+".tmp", data, 0600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

var intelRecipes = []Recipe{
	{"qwen3", "Qwen3 0.6B", "openvino", "OpenVINO/Qwen3-0.6B-int4-ov", "OpenVINO/Qwen3-0.6B-int4-ov", "f864c6106efb6c7f7b4ef274a78a98e37210dddd", []string{"chat"}, 0, 3072, 4096, 2048, "Apache-2.0", "INT4 chat on Intel Arc using OpenVINO.", "experimental"},
	{"qwen3-17b", "Qwen3 1.7B", "openvino", "OpenVINO/Qwen3-1.7B-int4-ov", "OpenVINO/Qwen3-1.7B-int4-ov", "6f32d81e9deebeca30bb5490a7176cf4fa8c79e3", []string{"chat"}, 0, 4096, 6144, 2048, "Apache-2.0", "INT4 chat on Intel Arc using OpenVINO.", "experimental"},
	{"qwen25", "Qwen2.5 1.5B Instruct", "openvino", "OpenVINO/Qwen2.5-1.5B-Instruct-int4-ov", "OpenVINO/Qwen2.5-1.5B-Instruct-int4-ov", "4d14c299e35d8b74e3471f9e92bd1377fae50736", []string{"chat"}, 0, 4096, 6144, 2048, "Apache-2.0", "INT4 instruction following on Intel Arc using OpenVINO.", "experimental"},
}
