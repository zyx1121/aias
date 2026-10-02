package main

import (
	"encoding/json"
	"testing"
)

func TestOfficialHubMetadataRejectsKnownIncompatibleFormatsWithoutClaimingReadiness(t *testing.T) {
	for _, tc := range []struct {
		row   string
		intel bool
		code  string
	}{
		{`{"id":"nvidia/Qwen3.5-122B-A10B-NVFP4","tags":["NVFP4"],"config":{"architectures":["Qwen3_5MoeForConditionalGeneration"]}}`, false, "requires-nvfp4"},
		{`{"id":"Qwen/Qwen3.5","config":{"architectures":["Qwen3_5MoeForConditionalGeneration"]}}`, false, "unsupported-architecture"},
		{`{"id":"meta-llama/Llama-3.1-8B","gated":"auto"}`, false, "requires-license"},
		{`{"id":"Qwen/Qwen3-0.6B","config":{"architectures":["Qwen3ForCausalLM"]}}`, false, ""},
		{`{"id":"microsoft/Phi","config":{"quantization_config":{"quant_method":"fp8"}}}`, false, "unsupported-quantization"},
		{`{"id":"Qwen/Qwen3-0.6B"}`, true, "requires-openvino"},
		{`{"id":"OpenVINO/Qwen3-0.6B-int4-ov"}`, true, ""},
		{`{"id":"third-party/new","config":{"architectures":["CustomModel"]}}`, false, ""},
		{`{"id":"nvidia-community/new","tags":["NVFP4"]}`, false, ""},
		{`{"id":"publisher/gguf","library_name":"gguf"}`, false, "unsupported-format"},
	} {
		var row map[string]any
		if err := json.Unmarshal([]byte(tc.row), &row); err != nil {
			t.Fatal(err)
		}
		if code := hubCompatibilityCode(row, tc.intel); code != tc.code {
			t.Fatalf("%s: got %q, want %q", tc.row, code, tc.code)
		}
	}
}

func TestOfficialFeedsHavePriorityWithoutIncludingLookalikePublishers(t *testing.T) {
	feeds := scanFeeds(false)
	for index, author := range officialPublishers {
		if feeds[index].Author != author || !officialRepository(author+"/model") {
			t.Fatal("missing official feed", author)
		}
	}
	if officialRepository("Qwen-community/model") || officialRepository("someone/nvidia-model") {
		t.Fatal("untrusted publisher treated as official")
	}
	if feeds := scanFeeds(true); len(feeds) != 1 || feeds[0].Author != "OpenVINO" {
		t.Fatal(feeds)
	}
}
