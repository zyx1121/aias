package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAccountPersistsHashAndRejectsKeys(t *testing.T) {
	t.Setenv("AIAS_ADMIN_USERNAME", "user")
	t.Setenv("AIAS_ADMIN_PASSWORD", "user")
	dir := t.TempDir()
	retiredKey, err := loadKey(dir, "admin")
	if err != nil {
		t.Fatal(err)
	}
	a, err := NewAuth(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if a.sessionSecret == retiredKey {
		t.Fatal("retired management key reused as the session signing secret")
	}
	r := httptest.NewRequest("POST", "http://localhost/api/v1/session", nil)
	if !a.Login(r, "user", "user") || a.Login(r, "other", "user") || a.Login(r, "user", "wrong") {
		t.Fatal("incorrect password authentication")
	}
	data, err := os.ReadFile(filepath.Join(dir, "account.json"))
	if err != nil {
		t.Fatal(err)
	}
	var saved map[string]any
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if _, ok := saved["password"]; ok || saved["hash"] == "user" {
		t.Fatal("plaintext password was persisted")
	}
	t.Setenv("AIAS_ADMIN_PASSWORD", "changed-default")
	restored, err := NewAuth(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if !restored.Login(r, "user", "user") || restored.Login(r, "user", "changed-default") {
		t.Fatal("restart did not preserve the account")
	}
	for _, key := range []string{a.Inference, a.sessionSecret} {
		if a.Login(r, "user", key) {
			t.Fatal("a key was accepted as a password")
		}
	}
	r.Header.Set("Authorization", "Bearer "+a.sessionSecret)
	if a.Role(r) != "" {
		t.Fatal("the retired management key still grants access")
	}
}

func TestLoginRateLimit(t *testing.T) {
	a := testApp(t).auth
	r := httptest.NewRequest("POST", "http://localhost/api/v1/session", nil)
	for i := 0; i < 10; i++ {
		if a.Login(r, "user", "wrong") {
			t.Fatal("wrong password accepted")
		}
	}
	if a.Login(r, "user", "user") {
		t.Fatal("rate limit was bypassed")
	}
	a.attempts[hostname(r.RemoteAddr)] = []time.Time{time.Now().Add(-2 * time.Minute)}
	if !a.Login(r, "user", "user") {
		t.Fatal("login remained blocked after the cooldown")
	}
}

func TestManagementRequiresSession(t *testing.T) {
	a := testApp(t)
	for _, body := range []string{`{"key":"` + a.auth.sessionSecret + `"}`, `{"username":"user","password":"wrong"}`} {
		w := request(a, "POST", "/api/v1/session", "localhost", "", body)
		if w.Code != 401 || len(w.Result().Cookies()) != 0 {
			t.Fatal("invalid login created a session")
		}
	}
	for _, path := range []string{"/api/v1/status", "/api/v1/api-key", "/api/v1/hardware"} {
		if w := request(a, "GET", path, "localhost", a.auth.sessionSecret, ""); w.Code != 401 {
			t.Fatalf("retired key reached %s", path)
		}
	}
	for _, path := range []string{"/api/v1/install", "/api/v1/deployments/qwen3/start", "/api/v1/deployments/qwen3/stop"} {
		if w := request(a, "POST", path, "localhost", a.auth.Inference, `{}`); w.Code != 403 {
			t.Fatalf("inference key reached %s", path)
		}
	}
	w := request(a, "DELETE", "/api/v1/session", "localhost", "session", "")
	cookies := w.Result().Cookies()
	if w.Code != 200 || len(cookies) != 1 || cookies[0].MaxAge != -1 {
		t.Fatal("logout did not clear the session cookie")
	}
}
