package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func hubFixture(t *testing.T, name string) (hubDetails, json.RawMessage) {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Metadata hubDetails
		Config   json.RawMessage
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	return fixture.Metadata, fixture.Config
}

func TestResolveImageReadsPinnedIndexInsteadOfLLMConfig(t *testing.T) {
	a := testApp(t)
	meta, config := hubFixture(t, "dreamshaper")
	meta.ID = "example/unlisted-image"
	paths := []string{}
	a.client = &http.Client{Transport: hubTransport(func(r *http.Request) (*http.Response, error) {
		paths = append(paths, r.URL.Path)
		data, _ := json.Marshal(meta)
		if len(paths) == 2 {
			data = config
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data)))}, nil
	})}
	w := request(a, "POST", "/api/v1/hub/resolve", "localhost", "session", `{"repo_id":"example/unlisted-image"}`)
	if w.Code != 200 || len(paths) != 2 || paths[1] != "/"+meta.ID+"/resolve/"+meta.SHA+"/model_index.json" {
		t.Fatal(paths, w.Code, w.Body.String())
	}
	r, ok := a.manager.recipeByID(resolvedID(meta.ID))
	if !ok || r.Revision != meta.SHA || r.Engine != "image" {
		t.Fatal(r)
	}
}

func TestPackedWeightRecipesUseActualBytes(t *testing.T) {
	for _, name := range []string{"qwen-awq", "qwen-gptq"} {
		t.Run(name, func(t *testing.T) {
			meta, raw := hubFixture(t, name)
			meta.ID = "example/" + name
			var cfg modelConfig
			json.Unmarshal(raw, &cfg)
			r, err := buildRecipe(meta, cfg, false)
			if err != nil || r.VRAM < 3000 || r.VRAM > 4000 {
				t.Fatal(r, err)
			}
			if r.Revision != meta.SHA || r.Maturity != "experimental" || !hasCapability(r, "chat") {
				t.Fatal(r)
			}
			// A large packed parameter count must not inflate the estimate to FP16.
			meta.Safetensors.Total *= 8
			same, err := buildRecipe(meta, cfg, false)
			if err != nil || same.VRAM != r.VRAM {
				t.Fatal(same, err)
			}
			c, _ := newCatalog(t.TempDir(), false)
			if err = c.add(r); err != nil {
				t.Fatal(err)
			}
			reopened, err := newCatalog(filepath.Dir(c.path), false)
			if saved, ok := reopened.get(r.ID); err != nil || !ok || saved.Revision != r.Revision {
				t.Fatal(saved, err)
			}
		})
	}
}

func TestRejectUnsupportedQuantizationWithoutGuessing(t *testing.T) {
	for _, config := range []string{
		`{"quant_method":"fp8","bits":8,"group_size":128}`,
		`{"quant_method":"gptq","bits":8,"group_size":128}`,
		`{"quant_method":"gptq","bits":4,"group_size":-1}`,
		`{"quant_method":"gptq","bits":4,"group_size":128,"checkpoint_format":"gptq_v2"}`,
		`{"quant_method":"awq","bits":4,"group_size":128,"version":"gemv","zero_point":true}`,
		`{"quant_method":"awq","bits":4,"group_size":128,"version":"gemm","zero_point":false}`,
		`"awq"`,
	} {
		meta, cfg := fixtureModel()
		json.Unmarshal([]byte(config), &cfg.Quantization)
		if _, err := buildRecipe(meta, cfg, false); err == nil {
			t.Fatal("admitted", config)
		}
	}
}

func TestSharedImageFamiliesAndPersistence(t *testing.T) {
	for _, name := range []string{"dreamshaper", "sdxl-turbo"} {
		meta, raw := hubFixture(t, name)
		meta.ID = "example/" + name
		var index map[string]json.RawMessage
		json.Unmarshal(raw, &index)
		r, err := buildImageRecipe(meta, index, false)
		if err != nil || r.Engine != "image" || r.Context != 0 || r.VRAM < 6144 || r.VRAM > 8192 || r.RAM < 7000 || !hasCapability(r, "image-to-image") {
			t.Fatal(r, err)
		}
		if _, err := buildImageRecipe(meta, index, true); err == nil {
			t.Fatal("CUDA image admitted on Intel")
		}
		dir := t.TempDir()
		c, _ := newCatalog(dir, false)
		if err = c.add(r); err != nil {
			t.Fatal(err)
		}
		c, err = newCatalog(dir, false)
		if saved, ok := c.get(r.ID); err != nil || !ok || saved.Revision != meta.SHA {
			t.Fatal(saved, err)
		}
	}
}

func TestImageRecipeRejectsIncompleteOrCustomPipelines(t *testing.T) {
	for _, change := range []func(*hubDetails, map[string]json.RawMessage){
		func(m *hubDetails, c map[string]json.RawMessage) { m.Gated = true },
		func(m *hubDetails, c map[string]json.RawMessage) {
			c["_class_name"] = json.RawMessage(`"FluxPipeline"`)
		},
		func(m *hubDetails, c map[string]json.RawMessage) {
			c["unet"] = json.RawMessage(`["repo_code","CustomUNet"]`)
		},
		func(m *hubDetails, c map[string]json.RawMessage) { c["auto_map"] = json.RawMessage(`{}`) },
		func(m *hubDetails, c map[string]json.RawMessage) { c["text_encoder"] = json.RawMessage(`[null,null]`) },
		func(m *hubDetails, c map[string]json.RawMessage) {
			for i := range m.Siblings {
				if m.Siblings[i].Name == "vae/diffusion_pytorch_model.fp16.safetensors" {
					m.Siblings[i].Size = 0
				}
			}
		},
		func(m *hubDetails, c map[string]json.RawMessage) {
			for i := range m.Siblings {
				if m.Siblings[i].Name == "tokenizer/vocab.json" {
					m.Siblings[i].Size = 0
				}
			}
		},
	} {
		meta, raw := hubFixture(t, "dreamshaper")
		var index map[string]json.RawMessage
		json.Unmarshal(raw, &index)
		change(&meta, index)
		if _, err := buildImageRecipe(meta, index, false); err == nil {
			t.Fatal("unsupported pipeline admitted")
		}
	}
}

func TestStandardImageGenerationBounds(t *testing.T) {
	for _, tc := range []struct {
		steps, guidance float64
		valid           bool
	}{{25, 7.5, true}, {50, 15, true}, {51, 7.5, false}, {25, 16, false}, {0, 0, false}} {
		err := validateGeneration(map[string]any{"prompt": "test", "steps": tc.steps, "guidance_scale": tc.guidance}, "image")
		if (err == nil) != tc.valid {
			t.Fatal(tc, err)
		}
	}
}
