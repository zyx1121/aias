package main

import (
	"context"
	"errors"
	"time"
)

// An uncertain worker response must not silently release a live GPU allocation.
// Stop that deployment before returning its reservation to the shared budget.
func (m *Manager) recoverRuntime(alias string) error {
	m.ops.Lock()
	defer m.ops.Unlock()
	m.mu.Lock()
	d := m.deployments[alias]
	if d == nil {
		m.mu.Unlock()
		return errors.New("unknown deployment")
	}
	d.Phase = "unhealthy"
	d.Desired = false
	d.Error = "Runtime response was interrupted; stopping the worker before releasing its resources."
	r, _ := m.recipeByID(d.RecipeID)
	runtime := d.Runtime
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	err := m.driver.Stop(ctx, r, runtime)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err == nil {
		d.Phase = "error"
		d.Runtime = Runtime{}
	} else {
		d.Error = err.Error()
	}
	return errors.Join(err, m.saveLocked())
}

type restoreRetry struct {
	next  time.Time
	tries int
}

// Restore owes a start to every deployment that was running before this service restarted.
// One that does not come back (its engine still starting after a Docker restart, a stop that
// could not be confirmed, a refused or failed start) is tried again after 30 s, then 60 s,
// 120 s and so on, at most every 10 minutes, 8 times. A person's stop or start ends it.
const (
	restoreRetryDelay = 30 * time.Second
	restoreRetries    = 8
)

// sharedEngine reports whether every deployment of the engine runs in one container.
// Ollama unloads one model and vLLM has a container per deployment.
func sharedEngine(engine string) bool { return engine != "ollama" && engine != "vllm" }

// retryRestore stops a deployment that may still hold resources and, once the stop is
// confirmed, starts it again.
func (m *Manager) retryRestore(ctx context.Context, alias string) {
	m.ops.Lock()
	m.mu.Lock()
	d := m.deployments[alias]
	if d == nil || !d.Installed || d.Active > 0 || (d.Phase != "unhealthy" && d.Phase != "stopped" && d.Phase != "error") {
		m.mu.Unlock()
		m.ops.Unlock()
		return
	}
	r, _ := m.recipeByID(d.RecipeID)
	if d.Runtime.Container == "" && sharedEngine(r.Engine) {
		// Stop would fall back to the engine's shared container. If another deployment on
		// this engine is live or changing, that container is theirs: give the retry up.
		for other, o := range m.deployments {
			if other == alias {
				continue
			}
			or, _ := m.recipeByID(o.RecipeID)
			if or.Engine == r.Engine && o.Phase != "stopped" && o.Phase != "error" {
				delete(m.retries, alias)
				m.mu.Unlock()
				m.ops.Unlock()
				return
			}
		}
	}
	runtime := d.Runtime
	runtime.Alias = alias
	m.mu.Unlock()
	stopCtx, cancel := context.WithTimeout(ctx, time.Minute)
	err := m.driver.Stop(stopCtx, r, runtime)
	cancel()
	m.mu.Lock()
	if err != nil {
		d.Error = err.Error()
	} else {
		d.Phase = "stopped"
		d.Error = ""
		d.Runtime = Runtime{}
	}
	m.mu.Unlock()
	m.ops.Unlock()
	if err == nil {
		m.Start(alias, nil)
	}
}

// retryRestores starts again what Restore could not bring back, when its time has come.
func (m *Manager) retryRestores(ctx context.Context) {
	m.mu.Lock()
	now := time.Now()
	busy := map[string]bool{}
	for _, j := range m.jobs {
		if j.State == "running" {
			busy[j.Alias] = true
		}
	}
	var due []string
	for alias, retry := range m.retries {
		d := m.deployments[alias]
		if d == nil || !d.Installed || d.Phase == "ready" || retry.tries >= restoreRetries {
			delete(m.retries, alias)
			continue
		}
		if m.restoring || busy[alias] || now.Before(retry.next) || (d.Phase != "unhealthy" && d.Phase != "stopped" && d.Phase != "error") {
			continue
		}
		retry.tries++
		retry.next = now.Add(min(restoreRetryDelay<<retry.tries, 10*time.Minute))
		m.retries[alias] = retry
		due = append(due, alias)
	}
	m.mu.Unlock()
	for _, alias := range due {
		m.retryRestore(ctx, alias)
	}
}

func (m *Manager) Reconcile(ctx context.Context) {
	m.mu.Lock()
	var entries []Deployment
	for _, d := range m.deployments {
		if d.Phase == "ready" && d.Active == 0 {
			entries = append(entries, *d)
		}
	}
	m.mu.Unlock()
	for _, d := range entries {
		r, _ := m.recipeByID(d.RecipeID)
		if _, ok := m.driver.Discover(ctx, r, d.Alias); !ok {
			m.mu.Lock()
			current := m.deployments[d.Alias]
			eligible := current.Phase == "ready" && current.Active == 0
			if eligible {
				current.Phase = "unhealthy"
			}
			m.mu.Unlock()
			if eligible {
				m.recoverRuntime(d.Alias)
			}
		}
	}
	m.retryRestores(ctx)
}
