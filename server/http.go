package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type App struct {
	manager       *Manager
	auth          *Auth
	webDir        string
	outDir        string
	inventoryPath string
	client        *http.Client
}

func jsonReply(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(value)
}
func apiError(w http.ResponseWriter, code int, err error) {
	jsonReply(w, code, map[string]any{"error": map[string]any{"message": err.Error(), "type": "aias_error"}})
}
func readJSON(w http.ResponseWriter, r *http.Request, out any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(out); err != nil {
		return errors.New("invalid JSON body")
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return errors.New("expected one JSON object")
	}
	return nil
}

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	if !a.auth.AllowedHost(r) {
		apiError(w, 421, errors.New("unrecognized host"))
		return
	}
	if !sameOrigin(r) {
		apiError(w, 403, errors.New("cross-origin requests are not allowed"))
		return
	}
	if r.URL.Path == "/health" {
		jsonReply(w, 200, map[string]any{"ok": true, "version": version, "revision": revision, "backend": "go"})
		return
	}
	if r.URL.Path == "/openapi.json" && r.Method == "GET" {
		a.openAPI(w)
		return
	}
	if r.URL.Path == "/mcp" {
		a.mcp(w, r)
		return
	}
	if r.URL.Path == "/api/v1/session" {
		a.session(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/v1/") {
		role := a.auth.Role(r)
		if role == "" {
			apiError(w, 401, errors.New("sign in or supply an API key"))
			return
		}
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			a.inference(w, r)
			return
		}
		if role != "admin" {
			apiError(w, 403, errors.New("an administrator key is required"))
			return
		}
		a.api(w, r)
		return
	}
	a.static(w, r)
}

func (a *App) session(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "GET":
		jsonReply(w, 200, map[string]any{"authenticated": a.auth.Role(r) == "admin", "domain": a.auth.Domain, "version": version})
	case "POST":
		var body struct {
			Key string `json:"key"`
		}
		if readJSON(w, r, &body) != nil {
			apiError(w, 400, errors.New("invalid sign-in request"))
			return
		}
		if !a.auth.Login(r, body.Key) {
			apiError(w, 401, errors.New("invalid key or too many attempts; retry in a minute"))
			return
		}
		http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: a.auth.Session(), Path: "/", HttpOnly: true, Secure: hostname(r.Host) == a.auth.Domain && a.auth.Domain != "", SameSite: http.SameSiteStrictMode, MaxAge: 43200})
		jsonReply(w, 200, map[string]bool{"authenticated": true})
	case "DELETE":
		http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", HttpOnly: true, MaxAge: -1})
		jsonReply(w, 200, map[string]bool{"authenticated": false})
	default:
		apiError(w, 405, errors.New("method not allowed"))
	}
}

func (a *App) hardware() map[string]any {
	a.manager.mu.Lock()
	gpu := a.manager.gpu
	a.manager.mu.Unlock()
	return hardwareInventory(a.inventoryPath, a.manager.stateDir, gpu)
}

func (a *App) api(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/v1/")
	switch {
	case path == "status" && r.Method == "GET":
		data := a.manager.Snapshot()
		data["domain"] = a.auth.Domain
		data["version"] = version
		jsonReply(w, 200, data)
	case path == "hardware" && r.Method == "GET":
		jsonReply(w, 200, a.hardware())
	case path == "recipes" && r.Method == "GET":
		jsonReply(w, 200, map[string]any{"schema_version": "v1", "recipes": recipes})
	case path == "hub" && r.Method == "GET":
		a.hub(w, r)
	case path == "plan" && r.Method == "POST":
		var body struct {
			Recipe string `json:"recipe_id"`
		}
		if readJSON(w, r, &body) != nil {
			apiError(w, 400, errors.New("invalid plan request"))
			return
		}
		a.manager.Refresh(r.Context())
		p, err := a.manager.Plan(body.Recipe)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		jsonReply(w, 200, p)
	case path == "install" && r.Method == "POST":
		var body struct {
			Recipe string `json:"recipe_id"`
			Start  bool   `json:"start"`
			Evict  bool   `json:"evict"`
		}
		if readJSON(w, r, &body) != nil {
			apiError(w, 400, errors.New("invalid install request"))
			return
		}
		job, err := a.manager.Install(body.Recipe, body.Start, body.Evict)
		if err != nil {
			apiError(w, 409, err)
			return
		}
		jsonReply(w, 202, job)
	case strings.HasPrefix(path, "deployments/") && r.Method == "POST":
		parts := strings.Split(path, "/")
		if len(parts) != 3 {
			apiError(w, 404, errors.New("not found"))
			return
		}
		var body struct {
			Evict  bool `json:"evict"`
			Pinned bool `json:"pinned"`
		}
		if readJSON(w, r, &body) != nil {
			apiError(w, 400, errors.New("invalid operation"))
			return
		}
		var job *Job
		var err error
		switch parts[2] {
		case "start":
			job, err = a.manager.Start(parts[1], body.Evict)
		case "stop":
			job, err = a.manager.Stop(parts[1])
		case "pin":
			err = a.manager.Pin(parts[1], body.Pinned)
		default:
			err = errors.New("unknown operation")
		}
		if err != nil {
			apiError(w, 409, err)
			return
		}
		if job != nil {
			jsonReply(w, 202, job)
		} else {
			jsonReply(w, 200, map[string]bool{"ok": true})
		}
	case strings.HasPrefix(path, "jobs/"):
		id := strings.TrimPrefix(path, "jobs/")
		if r.Method == "DELETE" {
			if err := a.manager.Cancel(id); err != nil {
				apiError(w, 404, err)
				return
			}
			jsonReply(w, 202, map[string]bool{"ok": true})
			return
		}
		if r.Method != "GET" {
			apiError(w, 405, errors.New("method not allowed"))
			return
		}
		job, ok := a.manager.Job(id)
		if !ok {
			apiError(w, 404, errors.New("job not found"))
			return
		}
		jsonReply(w, 200, job)
	case path == "chat/completions" && r.Method == "POST":
		a.chat(w, r)
	case path == "images" && r.Method == "POST":
		a.generate(w, r, "image")
	case path == "audio/generate" && r.Method == "POST":
		a.generate(w, r, "audio")
	case path == "audio/transcriptions" && r.Method == "POST":
		a.transcribe(w, r)
	case strings.HasPrefix(path, "files/") && r.Method == "GET":
		a.file(w, r, strings.TrimPrefix(path, "files/"))
	case path == "api-key" && r.Method == "GET":
		jsonReply(w, 200, map[string]string{"key": a.auth.Inference})
	case path == "admin-key" && r.Method == "GET":
		jsonReply(w, 200, map[string]string{"key": a.auth.Admin})
	default:
		apiError(w, 404, errors.New("API route not found"))
	}
}

func (a *App) hub(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	if len(q) > 160 {
		apiError(w, 400, errors.New("search is too long"))
		return
	}
	u := "https://huggingface.co/api/models?limit=24&sort=downloads&direction=-1&full=true&search=" + url.QueryEscape(q)
	req, _ := http.NewRequestWithContext(r.Context(), "GET", u, nil)
	resp, err := a.client.Do(req)
	if err != nil {
		apiError(w, 502, errors.New("Hugging Face is temporarily unavailable"))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		apiError(w, 502, errors.New("Hugging Face rejected the search"))
		return
	}
	var rows []map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&rows) != nil {
		apiError(w, 502, errors.New("invalid Hub response"))
		return
	}
	models := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		id, _ := row["id"].(string)
		ids := []string{}
		for _, recipe := range recipes {
			if recipe.HFRepo == id {
				ids = append(ids, recipe.ID)
			}
		}
		models = append(models, map[string]any{"id": id, "pipeline_tag": row["pipeline_tag"], "downloads": row["downloads"], "likes": row["likes"], "gated": row["gated"], "recipe_ids": ids, "source_url": "https://huggingface.co/" + id})
	}
	jsonReply(w, 200, map[string]any{"models": models})
}

func (a *App) alias(r *http.Request, model string) (string, error) {
	host := hostname(r.Host)
	if a.auth.Domain != "" && strings.HasSuffix(host, "."+a.auth.Domain) {
		alias := strings.TrimSuffix(host, "."+a.auth.Domain)
		recipe, ok := recipeByID(alias)
		if !ok {
			return "", errors.New("unknown model endpoint")
		}
		if model != "" && model != alias && model != recipe.Model {
			return "", errors.New("model does not match this endpoint")
		}
		return alias, nil
	}
	for _, recipe := range recipes {
		if model == recipe.ID || model == recipe.Model {
			return recipe.ID, nil
		}
	}
	return "", errors.New("choose an installed model alias")
}

func (a *App) inference(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/v1/models" && r.Method == "GET":
		data := a.manager.Snapshot()
		models := []map[string]any{}
		for _, d := range data["deployments"].([]map[string]any) {
			if d["ready"] == true && (hostname(r.Host) == a.auth.Domain || !strings.HasSuffix(hostname(r.Host), "."+a.auth.Domain) || hostname(r.Host) == d["alias"].(string)+"."+a.auth.Domain) {
				models = append(models, map[string]any{"id": d["alias"], "object": "model", "owned_by": "aias"})
			}
		}
		jsonReply(w, 200, map[string]any{"object": "list", "data": models})
	case r.URL.Path == "/v1/chat/completions" && r.Method == "POST":
		a.chat(w, r)
	case r.URL.Path == "/v1/images/generations" && r.Method == "POST":
		a.generate(w, r, "image")
	case r.URL.Path == "/v1/audio/generations" && r.Method == "POST":
		a.generate(w, r, "audio")
	case r.URL.Path == "/v1/audio/transcriptions" && r.Method == "POST":
		a.transcribe(w, r)
	case strings.HasPrefix(r.URL.Path, "/v1/jobs/") && r.Method == "GET":
		job, ok := a.manager.Job(strings.TrimPrefix(r.URL.Path, "/v1/jobs/"))
		if !ok {
			apiError(w, 404, errors.New("job not found"))
			return
		}
		jsonReply(w, 200, job)
	case strings.HasPrefix(r.URL.Path, "/v1/files/") && r.Method == "GET":
		a.file(w, r, strings.TrimPrefix(r.URL.Path, "/v1/files/"))
	default:
		apiError(w, 404, errors.New("this endpoint is not supported"))
	}
}

func (a *App) chat(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := readJSON(w, r, &body); err != nil {
		apiError(w, 400, err)
		return
	}
	model, _ := body["model"].(string)
	alias, err := a.alias(r, model)
	if err != nil {
		apiError(w, 400, err)
		return
	}
	d, recipe, release, err := a.manager.Lease(alias, "chat")
	if err != nil {
		apiError(w, 409, err)
		return
	}
	defer release()
	if err = validateMessages(body, recipe); err != nil {
		apiError(w, 400, err)
		return
	}
	if err = validateChatOptions(body, recipe); err != nil {
		apiError(w, 400, err)
		return
	}
	body["model"] = recipe.Model
	if _, ok := body["reasoning_effort"]; !ok {
		body["reasoning_effort"] = "none"
	}
	if recipe.Engine == "vllm" {
		body["chat_template_kwargs"] = map[string]any{"enable_thinking": body["reasoning_effort"] != "none"}
		delete(body, "reasoning_effort")
	}
	if _, ok := body["max_tokens"]; !ok {
		body["max_tokens"] = 512
	}
	encoded, _ := json.Marshal(body)
	workerContext, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	req, _ := http.NewRequestWithContext(workerContext, "POST", d.Runtime.URL+"/v1/chat/completions", bytes.NewReader(encoded))
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 10 * time.Minute}).Do(req)
	if err != nil {
		a.manager.recoverRuntime(alias)
		apiError(w, 502, errors.New("model request failed"))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		apiError(w, resp.StatusCode, responseError(resp))
		return
	}
	w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	buf := make([]byte, 16<<10)
	disconnected := false
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 && !disconnected {
			if _, err = w.Write(buf[:n]); err != nil {
				disconnected = true
			}
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		}
		if readErr != nil {
			if readErr != io.EOF {
				a.manager.recoverRuntime(alias)
			}
			return
		}
	}
}

func validateMessages(body map[string]any, recipe Recipe) error {
	messages, ok := body["messages"].([]any)
	if !ok || len(messages) == 0 || len(messages) > 100 {
		return errors.New("messages must contain 1 to 100 entries")
	}
	chars := 0
	images := 0
	for _, value := range messages {
		message, ok := value.(map[string]any)
		if !ok {
			return errors.New("invalid message")
		}
		if message["role"] != "user" && message["role"] != "assistant" && message["role"] != "system" {
			return errors.New("unsupported message role")
		}
		if s, ok := message["content"].(string); ok {
			chars += len([]rune(s))
			continue
		}
		parts, ok := message["content"].([]any)
		if !ok {
			return errors.New("invalid message content")
		}
		for _, part := range parts {
			p, ok := part.(map[string]any)
			if !ok {
				return errors.New("invalid content part")
			}
			if p["type"] == "text" {
				text, _ := p["text"].(string)
				chars += len([]rune(text))
				continue
			}
			if p["type"] != "image_url" || !hasCapability(recipe, "vision") {
				return errors.New("this deployment does not support that input type")
			}
			image, _ := p["image_url"].(map[string]any)
			u, _ := image["url"].(string)
			if err := validateImageDataURL(u); err != nil {
				return err
			}
			images++
		}
	}
	if chars > recipe.Context*2 {
		return errors.New("conversation is too long for this deployment; start a new chat")
	}
	if images > 1 {
		return errors.New("this deployment accepts one image per request")
	}
	return nil
}

var outputName = regexp.MustCompile(`^[a-f0-9]{32}\.(png|wav|json)$`)

func (a *App) file(w http.ResponseWriter, r *http.Request, name string) {
	if !outputName.MatchString(name) {
		apiError(w, 404, errors.New("file not found"))
		return
	}
	p := filepath.Join(a.outDir, name)
	info, err := os.Lstat(p)
	if err != nil || !info.Mode().IsRegular() || time.Since(info.ModTime()) > 24*time.Hour {
		apiError(w, 404, errors.New("file expired or not found"))
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeFile(w, r, p)
}

func (a *App) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" && r.Method != "HEAD" {
		apiError(w, 405, errors.New("method not allowed"))
		return
	}
	clean := filepath.Clean("/" + r.URL.Path)
	p := filepath.Join(a.webDir, clean)
	if clean == "/" {
		p = filepath.Join(a.webDir, "index.html")
	}
	if info, err := os.Stat(p); err != nil || info.IsDir() {
		apiError(w, 404, errors.New("page not found"))
		return
	}
	if strings.Contains(clean, "/_next/static/") {
		w.Header().Set("Cache-Control", "public,max-age=31536000,immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeFile(w, r, p)
}

func (a *App) background(ctx context.Context) {
	a.manager.Restore(ctx)
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.manager.Refresh(ctx)
			a.manager.Reconcile(ctx)
			a.pruneOutputs()
		}
	}
}

func (a *App) pruneOutputs() {
	entries, err := os.ReadDir(a.outDir)
	if err != nil {
		return
	}
	type output struct {
		name string
		info os.FileInfo
	}
	var files []output
	var total int64
	for _, e := range entries {
		if !outputName.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err == nil && info.Mode().IsRegular() {
			files = append(files, output{e.Name(), info})
			total += info.Size()
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].info.ModTime().Before(files[j].info.ModTime()) })
	for _, f := range files {
		if total <= 1<<30 && time.Since(f.info.ModTime()) <= 24*time.Hour {
			continue
		}
		if err = os.Remove(filepath.Join(a.outDir, f.name)); err != nil {
			log.Printf("prune: %v", err)
		} else {
			total -= f.info.Size()
		}
	}
}

var _ = fmt.Sprint
