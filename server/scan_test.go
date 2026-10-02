package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func scanResponse(value any) *http.Response {
	data, _ := json.Marshal(value)
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data))), Header: http.Header{}}
}
func awaitScan(t *testing.T, s *CatalogScanner) {
	t.Helper()
	select {
	case <-s.done:
	case <-time.After(15 * time.Second):
		s.pause()
		t.Fatal("scan did not finish")
	}
}

func TestBatchCatalogPersistsHundredsDeduplicatesAndNeverDeploys(t *testing.T) {
	a := testApp(t)
	var details atomic.Int32
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/models" {
			page := req.URL.Query().Get("cursor")
			offset := 0
			if page != "" {
				fmt.Sscanf(page, "page-%d", &offset)
			}
			var rows []map[string]string
			// Overlapping pages exercise de-duplication across continuation boundaries.
			for i := max(0, offset-1); i < min(300, offset+50); i++ {
				rows = append(rows, map[string]string{"id": fmt.Sprintf("example/model-%03d", i)})
			}
			response := scanResponse(rows)
			if offset+50 < 300 {
				response.Header.Set("Link", fmt.Sprintf(`<https://huggingface.co/api/models?cursor=page-%d>; rel="next"`, offset+50))
			}
			return response, nil
		}
		meta, cfg := fixtureModel()
		if strings.HasPrefix(req.URL.Path, "/api/models/") {
			details.Add(1)
			meta.ID = strings.TrimPrefix(req.URL.Path, "/api/models/")
			return scanResponse(meta), nil
		}
		if strings.HasSuffix(req.URL.Path, "/tokenizer_config.json") {
			return scanResponse(map[string]string{"chat_template": "{{ messages }}"}), nil
		}
		return scanResponse(cfg), nil
	})}
	s, err := newCatalogScanner(context.Background(), a, false)
	if err != nil {
		t.Fatal(err)
	}
	s.state.Feeds = []scanFeed{{Filter: "text-generation"}}
	a.scanner = s
	if err = s.start(175); err != nil {
		t.Fatal(err)
	}
	if err = s.start(175); err != nil {
		t.Fatal(err)
	}
	awaitScan(t, s)
	if summary := s.summary(); summary.Processed != 175 || summary.Compatible != 175 {
		t.Fatal(summary)
	}
	restarted, err := newCatalogScanner(context.Background(), a, false)
	if err != nil {
		t.Fatal(err)
	}
	if err = restarted.start(300); err != nil {
		t.Fatal(err)
	}
	awaitScan(t, restarted)
	if summary := restarted.summary(); summary.Compatible != 300 || summary.State != "completed" {
		t.Fatal(summary)
	}
	if details.Load() != 300 {
		t.Fatal("duplicate metadata requests", details.Load())
	}
	if len(a.manager.deployments) != 0 || len(a.manager.jobs) != 0 {
		t.Fatal("metadata scan changed deployments")
	}
	loaded, err := newCatalog(a.manager.stateDir, false)
	if err != nil {
		t.Fatal(err)
	}
	if recipe, ok := loaded.get(resolvedID("example/model-299")); !ok || recipe.Maturity != "compatible" {
		t.Fatal(recipe, ok)
	}
	// A fresh scan of the same upstream listing uses cached results.
	if err = restarted.start(300); err != nil {
		t.Fatal(err)
	}
	awaitScan(t, restarted)
	if details.Load() != 300 {
		t.Fatal("compatible cache was ignored")
	}
}

func TestScanPauseResumeAuthenticationAndCancellation(t *testing.T) {
	a := testApp(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	entered := make(chan struct{}, 1)
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/models" {
			return scanResponse([]map[string]string{{"id": "example/wait"}}), nil
		}
		entered <- struct{}{}
		<-req.Context().Done()
		return nil, req.Context().Err()
	})}
	s, err := newCatalogScanner(ctx, a, false)
	if err != nil {
		t.Fatal(err)
	}
	s.state.Feeds = []scanFeed{{}}
	a.scanner = s
	for _, key := range []string{"", a.auth.Inference} {
		w := request(a, "POST", "/api/v1/hub/scan", "localhost", key, `{"limit":10}`)
		if w.Code != 401 && w.Code != 403 {
			t.Fatal(w.Code)
		}
	}
	if w := request(a, "POST", "/api/v1/hub/scan", "localhost", "session", `{"limit":5001}`); w.Code != 400 {
		t.Fatal(w.Code)
	}
	if err = s.start(10); err != nil {
		t.Fatal(err)
	}
	<-entered
	s.pause()
	awaitScan(t, s)
	if summary := s.summary(); summary.State != "paused" || summary.Checked != 0 || summary.Detail != "" {
		t.Fatal(summary)
	}
	restored, err := newCatalogScanner(ctx, a, false)
	if err != nil || len(restored.state.Queue) != 1 {
		t.Fatal("lost pending model", err)
	}
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	if err = restored.start(10); err != nil {
		t.Fatal(err)
	}
	awaitScan(t, restored)
	if summary := restored.summary(); summary.Checked != 1 || summary.Unsupported != 1 {
		t.Fatal(summary)
	}
}

func TestScanTransientRetriesAndForeignContinuation(t *testing.T) {
	a := testApp(t)
	s, _ := newCatalogScanner(context.Background(), a, false)
	attempts := 0
	if err := s.retry(context.Background(), func() error {
		attempts++
		if attempts < 3 {
			return &hubFetchError{"retry", time.Millisecond}
		}
		return nil
	}); err != nil || attempts != 3 {
		t.Fatal(err, attempts)
	}
	attempts = 0
	if err := s.retry(context.Background(), func() error { attempts++; return errors.New("unsupported format") }); err == nil || attempts != 1 {
		t.Fatal(err, attempts)
	}
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		r := scanResponse([]any{})
		r.Header.Set("Link", `<https://evil.invalid/api/models?cursor=next>; rel="next"`)
		return r, nil
	})}
	if _, _, err := s.page(context.Background(), scanFeed{}); err == nil {
		t.Fatal("foreign continuation accepted")
	}
	// Do not quietly discard corrupted durable progress.
	os.WriteFile(filepath.Join(a.manager.stateDir, "catalog-scan.json"), []byte(`{broken`), 0600)
	if _, err := newCatalogScanner(context.Background(), a, false); err == nil {
		t.Fatal("invalid state accepted")
	}
}

func TestScanShutdownRetainsAutomaticResume(t *testing.T) {
	a := testApp(t)
	ctx, cancel := context.WithCancel(context.Background())
	entered := make(chan struct{}, 1)
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/models" {
			return scanResponse([]map[string]string{{"id": "example/pending"}}), nil
		}
		entered <- struct{}{}
		<-req.Context().Done()
		return nil, req.Context().Err()
	})}
	s, err := newCatalogScanner(ctx, a, false)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.start(10); err != nil {
		t.Fatal(err)
	}
	<-entered
	cancel()
	awaitScan(t, s)
	restored, err := newCatalogScanner(context.Background(), a, false)
	if err != nil {
		t.Fatal(err)
	}
	if restored.summary().State != "running" || len(restored.state.Queue) != 1 {
		t.Fatal("shutdown lost automatic resume", restored.summary())
	}
}

func TestChatArtifactValidationRequiresTemplateTokenizerAndEveryShard(t *testing.T) {
	a := testApp(t)
	meta, cfg := fixtureModel()
	recipe, _ := buildRecipe(meta, cfg, false)
	tokenizer := map[string]any{}
	index := map[string]any{"weight_map": map[string]string{"weight": "missing.safetensors"}}
	a.client = &http.Client{Transport: hubTransport(func(req *http.Request) (*http.Response, error) {
		if strings.HasSuffix(req.URL.Path, "index.json") {
			return scanResponse(index), nil
		}
		return scanResponse(tokenizer), nil
	})}
	if err := a.validateRepositoryFiles(context.Background(), meta, recipe, false); err == nil {
		t.Fatal("base model admitted without chat template")
	}
	tokenizer["chat_template"] = "{{ messages }}"
	if err := a.validateRepositoryFiles(context.Background(), meta, recipe, false); err != nil {
		t.Fatal(err)
	}
	tokenizer["auto_map"] = map[string]string{"AutoTokenizer": "custom.py"}
	if err := a.validateRepositoryFiles(context.Background(), meta, recipe, false); err == nil {
		t.Fatal("remote tokenizer code admitted")
	}
	delete(tokenizer, "auto_map")
	raw, _ := json.Marshal(meta)
	var value map[string]any
	json.Unmarshal(raw, &value)
	value["siblings"] = append(value["siblings"].([]any), map[string]any{"rfilename": "model.safetensors.index.json", "size": 100})
	raw, _ = json.Marshal(value)
	json.Unmarshal(raw, &meta)
	if err := a.validateRepositoryFiles(context.Background(), meta, recipe, false); err == nil {
		t.Fatal("missing shard admitted")
	}
	index["weight_map"] = map[string]string{"weight": "model.safetensors"}
	if err := a.validateRepositoryFiles(context.Background(), meta, recipe, false); err != nil {
		t.Fatal(err)
	}
}

func TestHubRetryUsesProviderResetWindow(t *testing.T) {
	if got := hubRetryDelay(http.Header{"Ratelimit": {`"api";r=0;t=240`}}); got != 241*time.Second {
		t.Fatal(got)
	}
	if got := hubRetryDelay(http.Header{"Retry-After": {"125"}}); got != 125*time.Second {
		t.Fatal(got)
	}
}
