package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type GPU struct {
	Shared  bool   `json:"shared_memory,omitempty"`
	Backend string `json:"backend,omitempty"`
	Name    string `json:"name"`
	Total   int    `json:"memory_total_mib"`
	Used    int    `json:"memory_used_mib"`
	Free    int    `json:"memory_free_mib"`
}

type Runtime struct {
	Token     string `json:"-"`
	Alias     string `json:"alias"`
	URL       string `json:"-"`
	Container string `json:"-"`
	Port      int    `json:"port,omitempty"`
}

type Deployment struct {
	Alias     string    `json:"alias"`
	RecipeID  string    `json:"recipe_id"`
	Installed bool      `json:"installed"`
	Desired   bool      `json:"desired_running"`
	Phase     string    `json:"phase"`
	Error     string    `json:"error,omitempty"`
	LastUsed  time.Time `json:"last_used"`
	Active    int       `json:"active_requests"`
	Runtime   Runtime   `json:"-"`
	Burst     int       `json:"-"`
}

type Job struct {
	ID       string     `json:"job_id"`
	Kind     string     `json:"kind"`
	Alias    string     `json:"alias"`
	State    string     `json:"state"`
	Detail   string     `json:"detail"`
	Started  time.Time  `json:"started"`
	Finished *time.Time `json:"finished,omitempty"`
	Result   any        `json:"result,omitempty"`
	cancel   context.CancelFunc
}

type Plan struct {
	Fits     bool     `json:"fits"`
	CanFit   bool     `json:"can_fit"`
	Need     int      `json:"need_mib"`
	Budget   int      `json:"budget_mib"`
	Reserved int      `json:"reserved_mib"`
	Free     int      `json:"free_mib"`
	RAM      int      `json:"ram_mib"`
	Disk     int      `json:"disk_mib"`
	Evict    []string `json:"evict"`
	Reason   string   `json:"reason,omitempty"`
	// YieldApps asks the application gateway to move idle GPU applications to CPU first,
	// until they give back at least YieldMiB of GPU memory.
	YieldApps bool `json:"yield_apps,omitempty"`
	YieldMiB  int  `json:"yield_mib,omitempty"`
}

type Driver interface {
	Stats(context.Context) (GPU, error)
	Install(context.Context, Recipe, func(string)) error
	Start(context.Context, Recipe, string, func(string)) (Runtime, error)
	Stop(context.Context, Recipe, Runtime) error
	Discover(context.Context, Recipe, string) (Runtime, bool)
}

type Manager struct {
	mu          sync.Mutex
	ops         sync.Mutex
	catalog     *Catalog
	driver      Driver
	stateDir    string
	deployments map[string]*Deployment
	jobs        map[string]*Job
	gpu         GPU
	gpuError    string
	// GPU memory held by the store's applications, reported by the application gateway.
	appVRAM int
	// The part of appVRAM the gateway can give back now: idle, ready applications only.
	appIdle   int
	resources func() Resources
	restoring bool
	// Deployments Restore could not stop: when Reconcile tries again and how often it has.
	retries map[string]restoreRetry
}

func NewManager(dir string, driver Driver) (*Manager, error) {
	m := &Manager{stateDir: dir, driver: driver, deployments: map[string]*Deployment{}, jobs: map[string]*Job{}, restoring: true, retries: map[string]restoreRetry{}}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	catalog, err := newCatalog(dir, nativeBackend())
	if err != nil {
		return nil, err
	}
	m.catalog = catalog
	data, err := os.ReadFile(filepath.Join(dir, "deployments.json"))
	if err == nil {
		var entries []*Deployment
		if err = json.Unmarshal(data, &entries); err != nil {
			return nil, fmt.Errorf("deployment state is invalid: %w", err)
		}
		for _, d := range entries {
			if _, ok := m.recipeByID(d.RecipeID); !ok || !slugPattern.MatchString(d.Alias) {
				continue
			}
			d.Active = 0
			d.Phase = "stopped"
			m.deployments[d.Alias] = d
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	// Applications keep running while this service restarts. Their last reported GPU memory must
	// count before Restore plans the models, or it looks like a foreign program's and blocks them.
	if data, err := os.ReadFile(filepath.Join(dir, applicationVRAMFile)); err == nil {
		var saved struct {
			MiB  int  `json:"mib"`
			Idle *int `json:"idle_mib"`
		}
		if json.Unmarshal(data, &saved) == nil && saved.MiB >= 0 && saved.MiB <= 1<<20 {
			m.appVRAM = saved.MiB
			m.appIdle = saved.MiB
			if saved.Idle != nil {
				m.appIdle = min(max(*saved.Idle, 0), saved.MiB)
			}
		}
	}
	return m, nil
}

func (m *Manager) saveLocked() error {
	entries := make([]*Deployment, 0, len(m.deployments))
	for _, d := range m.deployments {
		entries = append(entries, d)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Alias < entries[j].Alias })
	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return err
	}
	p := filepath.Join(m.stateDir, "deployments.json")
	if err = os.WriteFile(p+".tmp", data, 0600); err != nil {
		return err
	}
	return os.Rename(p+".tmp", p)
}

func (m *Manager) Refresh(ctx context.Context) {
	gpu, err := m.driver.Stats(ctx)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		m.gpuError = err.Error()
		return
	}
	m.gpu = gpu
	m.gpuError = ""
}

func (m *Manager) Restore(ctx context.Context) {
	m.Refresh(ctx)
	m.mu.Lock()
	entries := make([]Deployment, 0, len(m.deployments))
	for _, d := range m.deployments {
		entries = append(entries, *d)
	}
	m.mu.Unlock()
	sort.Slice(entries, func(i, j int) bool { return entries[i].Alias < entries[j].Alias })
	var restart []string
	for _, d := range entries {
		r, _ := m.recipeByID(d.RecipeID)
		// Stop even an unhealthy surviving container. A failed health probe
		// does not prove that its memory or old inference request has ended.
		m.mu.Lock()
		m.deployments[d.Alias].Phase = "unhealthy"
		m.mu.Unlock()
		stopCtx, cancel := context.WithTimeout(ctx, time.Minute)
		err := m.driver.Stop(stopCtx, r, Runtime{Alias: d.Alias})
		cancel()
		m.mu.Lock()
		if err == nil {
			m.deployments[d.Alias].Phase = "stopped"
		} else {
			m.deployments[d.Alias].Error = err.Error()
		}
		m.mu.Unlock()
		if d.Desired && d.Installed {
			m.mu.Lock()
			m.retries[d.Alias] = restoreRetry{next: time.Now().Add(restoreRetryDelay)}
			m.mu.Unlock()
		}
		if err != nil {
			continue
		}
		if d.Desired && d.Installed {
			restart = append(restart, d.Alias)
		}
	}
	m.mu.Lock()
	m.restoring = false
	m.mu.Unlock()
	// Account for every surviving runtime before making any placement decision.
	for _, alias := range restart {
		m.Start(alias, nil)
	}
}

// SetApplicationVRAM records the GPU memory the store's applications hold, so model
// placement counts it as reserved instead of refusing it as another program's. idle is
// the part the gateway can move to CPU now (idle, ready applications); a gateway that
// does not report it passes a negative value, and all of it counts as idle.
func (m *Manager) SetApplicationVRAM(mib, idle int) {
	if idle < 0 || idle > mib {
		idle = mib
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.appVRAM == mib && m.appIdle == idle {
		return
	}
	m.appVRAM = mib
	m.appIdle = idle
	data, _ := json.Marshal(map[string]int{"mib": mib, "idle_mib": idle})
	path := filepath.Join(m.stateDir, applicationVRAMFile)
	if err := os.WriteFile(path+".tmp", data, 0600); err == nil {
		_ = os.Rename(path+".tmp", path)
	}
}

const applicationVRAMFile = "applications-gpu.json"

func (m *Manager) reservedLocked() int {
	total := m.appVRAM
	for _, d := range m.deployments {
		if holdsResources(d) {
			r, _ := m.recipeByID(d.RecipeID)
			total += r.VRAM + d.Burst
		}
	}
	return total
}

// planLocked decides where a model fits. With yield, idle applications may move to CPU
// to make room; the application gateway does that before it asks for the start, so the
// start itself plans without it and never counts on memory that was not given back.
func (m *Manager) planLocked(r Recipe, alias string, yield bool) Plan {
	p := Plan{Need: r.VRAM, Budget: m.gpu.Total - 1536, Reserved: m.reservedLocked(), RAM: r.RAM, Disk: r.Disk, Evict: []string{}}
	if m.restoring {
		p.Reason = "Restoring the node; retry when initialization finishes."
		return p
	}
	if m.gpu.Shared {
		p.Need = r.RAM
		p.Budget = m.gpu.Total - 4096
		p.Reserved = 0
		for _, d := range m.deployments {
			if holdsResources(d) {
				other, _ := m.recipeByID(d.RecipeID)
				p.Reserved += other.RAM
			}
		}
	}
	p.Free = p.Budget - p.Reserved
	if d := m.deployments[alias]; d != nil && d.Phase == "ready" {
		p.Fits = true
		p.CanFit = true
		return p
	}
	if d := m.deployments[alias]; d == nil || !d.Installed {
		if err := m.storageLocked(r); err != nil {
			p.Reason = err.Error()
			return p
		}
	}
	if m.gpuError != "" || m.gpu.Total == 0 {
		p.Reason = "The inference device is unavailable. Check the driver and runtime."
		return p
	}
	if !m.gpu.Shared && m.gpu.Used-p.Reserved > 1536 {
		p.Reason = "Other applications are using GPU memory. Release it and plan again."
		return p
	}
	if !m.gpu.Shared && p.Need > p.Budget {
		p.Reason = "The model exceeds this GPU's usable memory budget."
		return p
	}
	var candidates []Deployment
	for _, d := range m.deployments {
		if d.Alias != alias && d.Phase == "ready" && d.Active == 0 {
			candidates = append(candidates, *d)
		}
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].LastUsed.Before(candidates[j].LastUsed) })
	// Idle applications give the GPU back to a model: the gateway moves them to CPU on request.
	// Only idle, ready ones move, so a plan never counts on what busy or loading ones hold.
	yieldable := min(m.appIdle, m.appVRAM)
	yielded := 0
	fits := func(freed int) bool {
		freed += yielded
		if !m.ramFitsLocked(r, p.Evict) {
			return false
		}
		if !m.gpu.Shared && (p.Reserved-freed+p.Need > p.Budget || m.gpu.Free+freed < p.Need+512) {
			return false
		}
		// These workers each have a single slot, so a different model needs replacement.
		if r.Engine == "audio" || r.Engine == "nemo" || r.Engine == "image" {
			for _, d := range m.deployments {
				other, _ := m.recipeByID(d.RecipeID)
				if d.Alias != alias && other.Engine == r.Engine && d.Phase != "stopped" && d.Phase != "error" && !contains(p.Evict, d.Alias) {
					return false
				}
			}
		}
		return true
	}
	if fits(0) {
		p.Fits = true
		p.CanFit = true
		return p
	}
	// The least GPU memory that must be given back, beyond what evicted models free.
	shortfall := func(evicted int) int {
		need := max(p.Reserved+p.Need-p.Budget, p.Need+512-m.gpu.Free) - evicted
		return max(need, 0)
	}
	// Idle applications move to CPU before any model stops: an application keeps working
	// on CPU and returns to the GPU by itself, while a stopped model stays stopped.
	if yield && !m.gpu.Shared && yieldable > 0 {
		if need := shortfall(0); need <= yieldable && fits(need) {
			p.CanFit = true
			p.YieldApps = true
			p.YieldMiB = need
			p.Reason = "Idle applications move to CPU to make room."
			return p
		}
	}
	if m.planEvictions(&p, candidates, fits) {
		return p
	}
	if yield && !m.gpu.Shared && yieldable > 0 {
		yielded = yieldable
		if m.planEvictions(&p, candidates, fits) {
			evicted := 0
			for _, a := range p.Evict {
				er, _ := m.recipeByID(m.deployments[a].RecipeID)
				evicted += er.VRAM
			}
			p.YieldApps = true
			p.YieldMiB = min(max(shortfall(evicted), 1), yieldable)
			return p
		}
	}
	p.Evict = []string{}
	p.Reason = "Not enough free inference memory. Models serving requests cannot be stopped."
	return p
}

// planEvictions finds the fewest, oldest idle models whose memory makes the plan fit.
func (m *Manager) planEvictions(p *Plan, candidates []Deployment, fits func(int) bool) bool {
	// Fewest evictions, oldest first. A desktop rarely has more than eight loaded models.
	if len(candidates) > 16 {
		candidates = candidates[:16]
	}
	for count := 1; count <= len(candidates); count++ {
		var best []string
		older := func(current, previous []string) bool {
			if previous == nil {
				return true
			}
			for i := len(current) - 1; i >= 0; i-- {
				a, b := m.deployments[current[i]].LastUsed, m.deployments[previous[i]].LastUsed
				if !a.Equal(b) {
					return a.Before(b)
				}
			}
			return false
		}
		var search func(int, int, int)
		search = func(at, left, freed int) {
			if left == 0 {
				if fits(freed) && older(p.Evict, best) {
					best = append([]string(nil), p.Evict...)
				}
				return
			}
			for i := at; i <= len(candidates)-left; i++ {
				p.Evict = append(p.Evict, candidates[i].Alias)
				cr, _ := m.recipeByID(candidates[i].RecipeID)
				search(i+1, left-1, freed+cr.VRAM)
				p.Evict = p.Evict[:len(p.Evict)-1]
			}
		}
		search(0, count, 0)
		if best != nil {
			p.Evict = best
			p.CanFit = true
			p.Reason = "Stop the listed models to make room."
			return true
		}
	}
	return false
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

func (m *Manager) Plan(id string) (Plan, error) {
	r, ok := m.recipeByID(id)
	if !ok {
		return Plan{}, errors.New("unknown recipe")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.planLocked(r, id, true), nil
}

func (m *Manager) jobLocked(kind, alias string, work func(context.Context, *Job) error) *Job {
	ctx, cancel := context.WithCancel(context.Background())
	j := &Job{ID: randomToken()[:12], Kind: kind, Alias: alias, State: "running", Detail: "queued", Started: time.Now(), cancel: cancel}
	m.jobs[j.ID] = j
	go func() {
		err := work(ctx, j)
		m.mu.Lock()
		defer m.mu.Unlock()
		now := time.Now()
		j.Finished = &now
		j.State = "done"
		if err != nil {
			j.State = "error"
			j.Detail = err.Error()
		} else {
			j.Detail = "done"
		}
		cancel()
		// Bound the in-memory history; deployment and model files remain durable.
		if len(m.jobs) > 200 {
			var finished []*Job
			for _, old := range m.jobs {
				if old.Finished != nil {
					finished = append(finished, old)
				}
			}
			sort.Slice(finished, func(i, j int) bool { return finished[i].Finished.Before(*finished[j].Finished) })
			for _, old := range finished {
				if len(m.jobs) <= 200 {
					break
				}
				delete(m.jobs, old.ID)
			}
		}
	}()
	copy := *j
	return &copy
}

func (m *Manager) progress(j *Job) func(string) {
	return func(s string) {
		if len(s) > 2000 {
			s = s[len(s)-2000:]
		}
		m.mu.Lock()
		j.Detail = s
		m.mu.Unlock()
	}
}

// Install installs a recipe and, with start, starts it. approved lists the models the person
// agreed to stop (the evict list of the plan they saw); the start stops no other model.
func (m *Manager) Install(id string, start bool, approved []string) (*Job, error) {
	r, ok := m.recipeByID(id)
	if !ok {
		return nil, errors.New("this model has no supported deployment recipe")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.restoring {
		return nil, errors.New("the node is still restoring its state")
	}
	if err := m.storageLocked(r); err != nil {
		return nil, err
	}
	d := m.deployments[id]
	if d != nil && (d.Phase == "installing" || holdsResources(d)) {
		return nil, errors.New("model is busy or already running")
	}
	if d == nil {
		d = &Deployment{Alias: id, RecipeID: id}
		m.deployments[id] = d
	}
	d.Phase = "installing"
	d.Error = ""
	if err := m.saveLocked(); err != nil {
		d.Phase = "error"
		d.Error = err.Error()
		return nil, err
	}
	return m.jobLocked("install", id, func(ctx context.Context, j *Job) error {
		err := m.driver.Install(ctx, r, m.progress(j))
		m.mu.Lock()
		if err != nil {
			d.Phase = "error"
			d.Error = err.Error()
		} else {
			d.Installed = true
			d.Phase = "stopped"
		}
		saveErr := m.saveLocked()
		m.mu.Unlock()
		if err != nil {
			return err
		}
		if saveErr != nil {
			return saveErr
		}
		if start {
			return m.start(ctx, id, approved, j)
		}
		return nil
	}), nil
}

// Start starts an installed model. It stops only models listed in approved, the evict list
// of the plan the person saw; nil approves none.
func (m *Manager) Start(alias string, approved []string) (*Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d := m.deployments[alias]
	if d == nil || !d.Installed {
		return nil, errors.New("install the model first")
	}
	if d.Phase != "stopped" && d.Phase != "error" {
		return nil, errors.New("model is already running or busy")
	}
	for _, j := range m.jobs {
		if j.Alias == alias && j.State == "running" {
			return nil, errors.New("model already has an operation in progress")
		}
	}
	delete(m.retries, alias)
	return m.jobLocked("start", alias, func(ctx context.Context, j *Job) error { return m.start(ctx, alias, approved, j) }), nil
}

func (m *Manager) start(ctx context.Context, alias string, approved []string, j *Job) error {
	// Serialize placement and eviction, then release while the worker loads.
	m.ops.Lock()
	m.Refresh(ctx)
	m.mu.Lock()
	d := m.deployments[alias]
	r, _ := m.recipeByID(d.RecipeID)
	p := m.planLocked(r, alias, false)
	// The plan here can differ from the one the person approved: a model that was busy may be
	// idle now, or an application that was meant to move to CPU kept the GPU. Never stop a model
	// they were not shown.
	var unapproved []string
	for _, a := range p.Evict {
		if !contains(approved, a) {
			unapproved = append(unapproved, a)
		}
	}
	if p.CanFit && len(unapproved) > 0 {
		p.Reason = "Starting needs to stop " + strings.Join(unapproved, ", ") + ". Approve the plan first."
		if len(approved) > 0 {
			p.Reason = "Resources changed since the plan was approved: starting now would also stop " + strings.Join(unapproved, ", ") + ". Plan again."
		}
	}
	if !p.CanFit || len(unapproved) > 0 {
		j.Result = map[string]any{"refused": true, "plan": p}
		m.mu.Unlock()
		m.ops.Unlock()
		return errors.New(p.Reason)
	}
	targets := make([]Deployment, 0, len(p.Evict))
	for _, a := range p.Evict {
		other := m.deployments[a]
		delete(m.retries, a)
		targets = append(targets, *other)
		other.Phase = "stopping"
		other.Desired = false
	}
	d.Phase = "starting"
	d.Desired = true
	d.Error = ""
	if err := m.saveLocked(); err != nil {
		for _, previous := range targets {
			*m.deployments[previous.Alias] = previous
		}
		d.Phase = "error"
		d.Desired = false
		m.mu.Unlock()
		m.ops.Unlock()
		return err
	}
	m.mu.Unlock()
	for index, target := range targets {
		tr, _ := m.recipeByID(target.RecipeID)
		m.progress(j)("Stopping " + target.Alias)
		err := m.driver.Stop(ctx, tr, target.Runtime)
		m.mu.Lock()
		if err != nil {
			m.deployments[target.Alias].Phase = "unhealthy"
			d.Phase = "error"
			d.Error = err.Error()
		} else {
			m.deployments[target.Alias].Phase = "stopped"
		}
		if err != nil {
			d.Desired = false
			for _, pending := range targets[index+1:] {
				*m.deployments[pending.Alias] = pending
			}
		}
		if saveErr := m.saveLocked(); err == nil {
			err = saveErr
		}
		if err != nil {
			d.Phase = "error"
			d.Desired = false
			for _, pending := range targets[index+1:] {
				*m.deployments[pending.Alias] = pending
			}
		}
		m.mu.Unlock()
		if err != nil {
			m.ops.Unlock()
			return err
		}
	}
	m.ops.Unlock()
	runtime, err := m.driver.Start(ctx, r, alias, m.progress(j))
	var cleanupErr error
	if err != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), time.Minute)
		cleanupErr = m.driver.Stop(cleanup, r, Runtime{Alias: alias})
		cancel()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		d.Phase = "error"
		if cleanupErr != nil {
			d.Phase = "unhealthy"
		}
		d.Error = err.Error()
		d.Desired = false
	} else {
		d.Phase = "ready"
		d.Runtime = runtime
		d.LastUsed = time.Now()
	}
	saveErr := m.saveLocked()
	if err != nil {
		return err
	}
	return saveErr
}

func (m *Manager) Stop(alias string) (*Job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d := m.deployments[alias]
	if d == nil {
		return nil, errors.New("unknown deployment")
	}
	if d.Active > 0 {
		return nil, errors.New("model is serving requests; wait for them to finish")
	}
	if d.Phase != "ready" && d.Phase != "error" && d.Phase != "unhealthy" {
		return nil, errors.New("model is not ready to stop")
	}
	delete(m.retries, alias)
	d.Phase = "stopping"
	d.Desired = false
	if err := m.saveLocked(); err != nil {
		d.Phase = "unhealthy"
		return nil, err
	}
	copy := *d
	r, _ := m.recipeByID(d.RecipeID)
	return m.jobLocked("stop", alias, func(ctx context.Context, j *Job) error {
		err := m.driver.Stop(ctx, r, copy.Runtime)
		m.mu.Lock()
		defer m.mu.Unlock()
		if err != nil {
			d.Phase = "unhealthy"
			d.Error = err.Error()
		} else {
			d.Phase = "stopped"
			d.Runtime = Runtime{}
		}
		return errors.Join(err, m.saveLocked())
	}), nil
}

func (m *Manager) Lease(alias, capability string) (Deployment, Recipe, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d := m.deployments[alias]
	if d == nil || d.Phase != "ready" {
		return Deployment{}, Recipe{}, nil, errors.New("model is not ready")
	}
	r, _ := m.recipeByID(d.RecipeID)
	if !hasCapability(r, capability) {
		return Deployment{}, Recipe{}, nil, errors.New("model does not support this operation")
	}
	limit := 2
	if r.Engine == "openvino" {
		limit = 1
	}
	if r.Engine == "image" || r.Engine == "audio" || r.Engine == "nemo" {
		limit = 1
	}
	if d.Active >= limit {
		return Deployment{}, Recipe{}, nil, errors.New("model is busy; retry after the current request")
	}
	d.Active++
	d.LastUsed = time.Now()
	copy := *d
	var once sync.Once
	release := func() { once.Do(func() { m.mu.Lock(); d.Active--; d.LastUsed = time.Now(); m.mu.Unlock() }) }
	return copy, r, release, nil
}

func (m *Manager) Snapshot() map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	deployments := make([]map[string]any, 0, len(m.deployments))
	for _, d := range m.deployments {
		r, _ := m.recipeByID(d.RecipeID)
		deployments = append(deployments, map[string]any{"alias": d.Alias, "recipe_id": d.RecipeID, "model": r.Model, "engine": r.Engine, "title": r.Title, "capabilities": r.Capabilities, "phase": d.Phase, "ready": d.Phase == "ready", "installed": d.Installed, "active_requests": d.Active, "last_used": d.LastUsed, "error": d.Error, "vram_mib": r.VRAM, "ram_mib": r.RAM})
	}
	sort.Slice(deployments, func(i, j int) bool { return deployments[i]["alias"].(string) < deployments[j]["alias"].(string) })
	jobs := make([]Job, 0, len(m.jobs))
	for _, j := range m.jobs {
		jobs = append(jobs, *j)
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].Started.After(jobs[j].Started) })
	if len(jobs) > 50 {
		jobs = jobs[:50]
	}
	reserved, budget := m.reservedLocked(), m.gpu.Total-1536
	if m.gpu.Shared {
		reserved = 0
		budget = m.gpu.Total - 4096
		for _, d := range m.deployments {
			if holdsResources(d) {
				r, _ := m.recipeByID(d.RecipeID)
				reserved += r.RAM
			}
		}
	}
	return map[string]any{"catalog_size": len(m.catalog.all()), "deployments": deployments, "jobs": jobs, "gpu": m.gpu, "gpu_error": m.gpuError, "budget_mib": budget, "reserved_mib": reserved, "availability": m.availabilityLocked()}
}

func (m *Manager) Job(id string) (Job, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	j, ok := m.jobs[id]
	if !ok {
		return Job{}, false
	}
	return *j, true
}

func (m *Manager) Cancel(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	j := m.jobs[id]
	if j == nil {
		return errors.New("unknown job")
	}
	if j.State != "running" {
		return nil
	}
	j.Detail = "Cancellation requested; waiting for the worker to stop."
	j.cancel()
	return nil
}
