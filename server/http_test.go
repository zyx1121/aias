package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testApp(t *testing.T) *App {
	t.Helper()
	t.Setenv("AIAS_ADMIN_USERNAME", "user")
	t.Setenv("AIAS_ADMIN_PASSWORD", "user")
	m := testManager(t, &fakeDriver{})
	auth, err := NewAuth(m.stateDir, "nvidia.aias.zyx.tw")
	if err != nil {
		t.Fatal(err)
	}
	return &App{manager: m, auth: auth, webDir: t.TempDir(), outDir: t.TempDir()}
}
func request(a *App, method, path, host, key, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://"+host+path, strings.NewReader(body))
	if key == "session" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: a.auth.Session()})
	} else if key != "" {
		r.Header.Set("Authorization", "Bearer "+key)
	}
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestAuthenticationBoundary(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct {
		path, host, key string
		want            int
	}{
		{"/api/v1/status", "localhost", "", 401},
		{"/api/v1/status", "localhost", a.auth.Inference, 403},
		{"/api/v1/status", "localhost", "session", 200},
		{"/api/v1/admin-key", "localhost", "", 401},
		{"/api/v1/admin-key", "localhost", a.auth.Inference, 403},
		{"/api/v1/admin-key", "localhost", "session", 404},
		{"/v1/models", "qwen35.nvidia.aias.zyx.tw", a.auth.Inference, 200},
		{"/v1/models", "evil.test", "session", 421},
		{"/v1/models", "x.y.nvidia.aias.zyx.tw", "session", 421},
		{"/mcp", "nvidia.aias.zyx.tw", "", 401},
	} {
		if w := request(a, "GET", tc.path, tc.host, tc.key, ""); w.Code != tc.want {
			t.Errorf("%s %s: %d, want %d", tc.host, tc.path, w.Code, tc.want)
		}
	}
}
func TestModelHostnameFiltersAndRejectsMismatch(t *testing.T) {
	a := testApp(t)
	addDeployment(a.manager, "qwen35", "ready")
	addDeployment(a.manager, "qwen3", "ready")
	w := request(a, "GET", "/v1/models", "qwen35.nvidia.aias.zyx.tw", a.auth.Inference, "")
	var result struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	json.Unmarshal(w.Body.Bytes(), &result)
	if len(result.Data) != 1 || result.Data[0].ID != "qwen35" {
		t.Fatal(w.Body.String())
	}
	w = request(a, "POST", "/v1/chat/completions", "qwen35.nvidia.aias.zyx.tw", a.auth.Inference, `{"model":"qwen3","messages":[{"role":"user","content":"hello"}]}`)
	if w.Code != 400 {
		t.Fatal("cross-model request accepted")
	}
}
func TestCrossOriginAndSession(t *testing.T) {
	a := testApp(t)
	r := httptest.NewRequest("POST", "http://localhost/api/v1/session", strings.NewReader(`{"username":"user","password":"user"}`))
	r.Header.Set("Origin", "https://evil.test")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("cross-origin login accepted")
	}
	w = request(a, "POST", "/api/v1/session", "nvidia.aias.zyx.tw", "", `{"username":"user","password":"user"}`)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].Domain != "" {
		t.Fatal("insecure session cookie")
	}
	r = httptest.NewRequest("GET", "https://nvidia.aias.zyx.tw/api/v1/status", nil)
	r.AddCookie(cookies[0])
	w = httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal("session not accepted")
	}
}
func TestChatStreamsAndHoldsLease(t *testing.T) {
	a := testApp(t)
	addDeployment(a.manager, "qwen3", "ready")
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := a.manager.Stop("qwen3"); err == nil {
			t.Error("lease missing during inference")
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		if body["model"] != "Qwen/Qwen3-0.6B" {
			t.Error("wrong worker model")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: [DONE]\n\n"))
	}))
	defer worker.Close()
	a.manager.deployments["qwen3"].Runtime.URL = worker.URL
	w := request(a, "POST", "/v1/chat/completions", "localhost", a.auth.Inference, `{"model":"qwen3","stream":true,"messages":[{"role":"user","content":"hello"}]}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "[DONE]") {
		t.Fatal(w.Body.String())
	}
	if a.manager.deployments["qwen3"].Active != 0 {
		t.Fatal("lease leaked")
	}
}
func TestRemoteImagesAreRejected(t *testing.T) {
	r, _ := recipeByID("qwen35")
	var body map[string]any
	json.Unmarshal([]byte(`{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"http://169.254.169.254/secret"}}]}]}`), &body)
	if validateMessages(body, r) == nil {
		t.Fatal("remote image URL accepted")
	}
}

func TestChatOptionsDoNotBypassLimits(t *testing.T) {
	r, _ := recipeByID("qwen3")
	for _, body := range []map[string]any{{"max_tokens": "4096"}, {"max_tokens": float64(99999)}, {"max_tokens": 1.5}, {"max_completion_tokens": float64(99999)}, {"stream": "yes"}, {"reasoning_effort": true}} {
		if validateChatOptions(body, r) == nil {
			t.Errorf("invalid options accepted: %v", body)
		}
	}
}

func TestGenerationRejectsInvalidInputBeforeAdmission(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct{ path, body string }{
		{"/v1/images/generations", `{"model":"sd-turbo","prompt":"test","n":2}`},
		{"/v1/images/generations", `{"model":"sd-turbo","prompt":"test","size":"1024x1024"}`},
		{"/v1/images/generations", `{"model":"sd-turbo","prompt":"test","image":"http://localhost/private"}`},
		{"/v1/images/generations", `{"model":"sd-turbo","prompt":"test","steps":1.5}`},
		{"/v1/audio/generations", `{"model":"musicgen","prompt":"test","duration_s":"30"}`},
		{"/v1/audio/generations", `{"model":"musicgen","prompt":"test","duration_s":1000}`},
	} {
		w := request(a, "POST", tc.path, "localhost", a.auth.Inference, tc.body)
		if w.Code != 400 {
			t.Errorf("invalid generation reached admission: %d %s", w.Code, w.Body.String())
		}
	}
}

func TestStaticExportPaths(t *testing.T) {
	a := testApp(t)
	if err := os.WriteFile(filepath.Join(a.webDir, "index.html"), []byte("AIAS export"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/index.html"} {
		w := request(a, "GET", path, "localhost", "", "")
		// ServeFile redirects an explicit index.html, while / serves the export.
		if path == "/" && (w.Code != 200 || !strings.Contains(w.Body.String(), "AIAS export")) {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, path := range []string{"/C:/Windows/win.ini", "/%5c..%5cprivate.txt"} {
		if w := request(a, "GET", path, "localhost", "", ""); w.Code != 404 {
			t.Fatal("unsafe Windows path", w.Code)
		}
	}
}
