package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func fixtureModel() (hubDetails, modelConfig) {
	var meta hubDetails
	json.Unmarshal([]byte(`{"id":"example/Qwen-small","sha":"1111111111111111111111111111111111111111","safetensors":{"total":600000000},"siblings":[{"rfilename":"model.safetensors","size":1200000000},{"rfilename":"tokenizer.json","size":100},{"rfilename":"tokenizer_config.json","size":100}],"cardData":{"license":"apache-2.0"}}`), &meta)
	return meta, modelConfig{Architectures: []string{"Qwen3ForCausalLM"}, Context: 32768}
}

func TestNVFP4ExplainsRuntimeRequirementBeforeUnknownArchitecture(t *testing.T) {
	meta, cfg := fixtureModel()
	cfg.Architectures = []string{"Qwen3_5MoeForConditionalGeneration"}
	cfg.Quantization = map[string]any{"quant_method": "modelopt", "quant_algo": "NVFP4"}
	_, err := buildRecipe(meta, cfg, false)
	if err == nil || !strings.Contains(err.Error(), "Blackwell") || !strings.Contains(err.Error(), "memory") {
		t.Fatalf("missing hardware and runtime explanation: %v", err)
	}
	// Other unsupported architectures do not inherit an NVFP4 diagnosis.
	cfg.Quantization = nil
	_, err = buildRecipe(meta, cfg, false)
	if err == nil || strings.Contains(err.Error(), "NVFP4") {
		t.Fatalf("incorrect format diagnosis: %v", err)
	}
}
func TestSharedRecipeCompatibilityAndResourceBounds(t *testing.T) {
	meta, cfg := fixtureModel()
	recipe, err := buildRecipe(meta, cfg, false)
	if err != nil || recipe.Revision != meta.SHA || recipe.Context != 2048 || recipe.VRAM < 3000 || recipe.Disk < 45000 {
		t.Fatalf("bad plan: %+v %v", recipe, err)
	}
	cases := []struct {
		name   string
		change func(*hubDetails, *modelConfig)
	}{
		{"mlx-library", func(m *hubDetails, c *modelConfig) { m.Library = "mlx" }},
		{"mlx-quantization", func(m *hubDetails, c *modelConfig) { c.AlternativeQuantization = map[string]any{"bits": 4} }},
		{"embeddings-with-causal-architecture", func(m *hubDetails, c *modelConfig) { m.Pipeline = "feature-extraction" }},
		{"reranker-with-causal-architecture", func(m *hubDetails, c *modelConfig) { m.Pipeline = "text-ranking" }},
		{"gated", func(m *hubDetails, c *modelConfig) { m.Gated = "auto" }},
		{"remote-code", func(m *hubDetails, c *modelConfig) { c.AutoMap = map[string]any{"AutoModel": "code.Model"} }},
		{"quantized", func(m *hubDetails, c *modelConfig) { c.Quantization = map[string]any{"quant_method": "awq"} }},
		{"unknown", func(m *hubDetails, c *modelConfig) { c.Architectures = []string{"NewRemoteModel"} }},
		{"gguf-only", func(m *hubDetails, c *modelConfig) { m.Siblings = nil }},
		{"unbounded", func(m *hubDetails, c *modelConfig) { m.Safetensors.Total = 1 << 50 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, c := fixtureModel()
			tc.change(&m, &c)
			if _, err := buildRecipe(m, c, false); err == nil {
				t.Fatal("unsafe model admitted")
			}
		})
	}
	cfg.Architectures = []string{"WhisperForConditionalGeneration"}
	recipe, err = buildRecipe(meta, cfg, false)
	if err != nil || recipe.Context != 448 || !hasCapability(recipe, "transcription") {
		t.Fatal(recipe, err)
	}
}
func TestResolvePinsRevisionAndPersistsAlias(t *testing.T) {
	a := testApp(t)
	meta, cfg := fixtureModel()
	calls := 0
	a.client = &http.Client{Transport: hubTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		var value any
		if calls == 1 {
			if r.URL.Path != "/api/models/"+meta.ID {
				t.Fatal(r.URL)
			}
			value = meta
		} else if calls == 3 {
			if r.URL.Path != "/"+meta.ID+"/resolve/"+meta.SHA+"/tokenizer_config.json" {
				t.Fatal("tokenizer revision not pinned", r.URL)
			}
			value = map[string]string{"chat_template": "{% for m in messages %}{{m.content}}{% endfor %}"}
		} else {
			if r.URL.Path != "/"+meta.ID+"/resolve/"+meta.SHA+"/config.json" {
				t.Fatal("revision not pinned", r.URL)
			}
			value = cfg
		}
		data, _ := json.Marshal(value)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data)))}, nil
	})}
	w := request(a, "POST", "/api/v1/hub/resolve", "localhost", "session", `{"repo_id":"example/Qwen-small"}`)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	c, err := newCatalog(a.manager.stateDir, false)
	if err != nil {
		t.Fatal(err)
	}
	recipe, ok := c.get(resolvedID(meta.ID))
	if !ok || recipe.Revision != meta.SHA {
		t.Fatal("lost recipe", recipe)
	}
	if _, err = a.manager.Plan(recipe.ID); err != nil {
		t.Fatal(err)
	}
	if alias, err := a.alias(httprequest("https://"+recipe.ID+".nvidia.aias.zyx.tw/v1"), recipe.Model); err != nil || alias != recipe.ID {
		t.Fatal(alias, err)
	}
	// An existing recipe does not silently move to a newer upstream revision.
	request(a, "POST", "/api/v1/hub/resolve", "localhost", "session", `{"repo_id":"example/Qwen-small"}`)
	if calls != 3 {
		t.Fatal("pinned recipe was fetched again")
	}
	if w = request(a, "POST", "/api/v1/hub/resolve", "localhost", "session", `{"repo_id":"../private"}`); w.Code != 400 {
		t.Fatal(w.Code)
	}
}
func httprequest(target string) *http.Request { r, _ := http.NewRequest("GET", target, nil); return r }

func TestIntelSharedMemoryEvictionProtectsBusyModels(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	c, err := newCatalog(m.stateDir, true)
	if err != nil {
		t.Fatal(err)
	}
	m.catalog = c
	m.gpu = GPU{Name: "Intel Arc", Total: 12000, Used: 7000, Free: 5000, Shared: true, Backend: "openvino"}
	m.resources = func() Resources { return Resources{12000, 5200, 200000} }
	addDeployment(m, "qwen3", "ready")
	p, err := m.Plan("qwen25")
	if err != nil || p.Fits || !p.CanFit || len(p.Evict) != 1 || p.Need != 4096 {
		t.Fatal(p, err)
	}
	m.deployments["qwen3"].Active = 1
	p, _ = m.Plan("qwen25")
	if p.CanFit {
		t.Fatal("busy model was evicted", p)
	}
	m.deployments["qwen3"].Active = 0
	m.resources = func() Resources { return Resources{32768, 24000, 200000} }
	m.gpu.Total = 32768
	m.gpu.Free = 24000
	p, _ = m.Plan("qwen25")
	if !p.Fits {
		t.Fatal("shared memory counted as desktop VRAM", p)
	}
}
