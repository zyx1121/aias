package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func randomID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func (m *Manager) reserveBurst(alias string, mib int) (func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d := m.deployments[alias]
	if d == nil {
		return nil, errors.New("model disappeared")
	}
	if m.gpuError != "" || d.Phase != "ready" || m.reservedLocked()+mib > m.gpu.Total-1536 || m.gpu.Free < mib+512 {
		return nil, errors.New("not enough free GPU memory for this request; reduce its duration or stop another model")
	}
	d.Burst += mib
	return func() { m.mu.Lock(); d.Burst -= mib; m.mu.Unlock() }, nil
}

func (a *App) generate(w http.ResponseWriter, r *http.Request, engine string) {
	var body map[string]any
	if err := readJSON(w, r, &body); err != nil {
		apiError(w, 400, err)
		return
	}
	if err := validateGeneration(body, engine); err != nil {
		apiError(w, 400, err)
		return
	}
	model, _ := body["model"].(string)
	alias, err := a.alias(r, model)
	if err != nil {
		apiError(w, 400, err)
		return
	}
	recipe, _ := a.manager.recipeByID(alias)
	capability := "text-to-image"
	if engine == "audio" {
		capability = "music"
		if recipe.ID == "audiogen" {
			capability = "sound-effects"
		}
	}
	prompt, _ := body["prompt"].(string)
	limit := 2000
	if engine == "audio" {
		limit = 500
	}
	if len(strings.TrimSpace(prompt)) == 0 || len([]rune(prompt)) > limit {
		apiError(w, 400, errors.New("prompt is empty or too long"))
		return
	}
	d, recipe, release, err := a.manager.Lease(alias, capability)
	if err != nil {
		apiError(w, 409, err)
		return
	}
	if recipe.Engine != engine {
		release()
		apiError(w, 400, errors.New("wrong model type"))
		return
	}
	burstRelease := func() {}
	if engine == "audio" {
		duration := 5.0
		if v, ok := body["duration_s"].(float64); ok {
			duration = v
		}
		if duration < 0.5 || duration > 30 {
			release()
			apiError(w, 400, errors.New("duration must be 0.5 to 30 seconds"))
			return
		}
		body["duration_s"] = duration
		burst := int(math.Ceil(duration * 100))
		if recipe.ID == "audiogen" {
			burst = int(math.Ceil(math.Min(duration, 10)*76 + math.Max(0, duration-10)*40))
		}
		if burst < 128 {
			burst = 128
		}
		a.manager.Refresh(r.Context())
		burstRelease, err = a.manager.reserveBurst(alias, burst)
		if err != nil {
			release()
			apiError(w, 409, err)
			return
		}
	}
	a.manager.mu.Lock()
	job := a.manager.jobLocked("generate-"+engine, alias, func(ctx context.Context, j *Job) error {
		defer release()
		defer burstRelease()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		a.manager.progress(j)("Generating " + engine)
		// Workers complete bounded inference even if the HTTP client disconnects.
		// Retain the lease until they finish; cancellation never frees live GPU work.
		resp, err := postJSON(context.Background(), d.Runtime.URL+"/generate", body, 15*time.Minute)
		if err != nil {
			a.manager.recoverRuntime(alias)
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return responseError(resp)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		if err != nil {
			a.manager.recoverRuntime(alias)
			return err
		}
		if len(data) >= 32<<20 {
			return errors.New("generated output exceeds the limit")
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		ext := ".png"
		if engine == "audio" {
			ext = ".wav"
		}
		name := randomID() + ext
		if err = os.MkdirAll(a.outDir, 0700); err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(a.outDir, name), data, 0600); err != nil {
			return err
		}
		result := map[string]any{}
		json.Unmarshal([]byte(resp.Header.Get("X-Aias-Result")), &result)
		result["url"] = "/api/v1/files/" + name
		result["api_url"] = "/v1/files/" + name
		result["filename"] = name
		result["license"] = recipe.License
		a.manager.mu.Lock()
		j.Result = result
		a.manager.mu.Unlock()
		return nil
	})
	a.manager.mu.Unlock()
	if r.URL.Path == "/v1/images/generations" {
		completed, err := a.waitJob(r.Context(), job.ID)
		if err != nil {
			apiError(w, 502, err)
			return
		}
		result := completed.Result.(map[string]any)
		name := result["filename"].(string)
		data, err := os.ReadFile(filepath.Join(a.outDir, name))
		if err != nil {
			apiError(w, 500, err)
			return
		}
		jsonReply(w, 200, map[string]any{"created": time.Now().Unix(), "data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(data)}}})
		return
	}
	jsonReply(w, 202, job)
}

func (a *App) waitJob(ctx context.Context, id string) (Job, error) {
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		job, ok := a.manager.Job(id)
		if !ok {
			return Job{}, errors.New("job not found")
		}
		if job.State == "done" {
			return job, nil
		}
		if job.State == "error" {
			return job, errors.New(job.Detail)
		}
		select {
		case <-ctx.Done():
			return Job{}, ctx.Err()
		case <-ticker.C:
		}
	}
}
