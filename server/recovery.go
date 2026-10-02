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
}
