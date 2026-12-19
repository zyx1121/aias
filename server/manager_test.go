package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeDriver struct {
	mu          sync.Mutex
	started     []string
	stopped     []string
	startGate   chan struct{}
	installGate chan struct{}
	stopError   bool
}

func (d *fakeDriver) Stats(context.Context) (GPU, error) {
	return GPU{Name: "Test GPU", Total: 10240, Used: 1024, Free: 9216}, nil
}
func (d *fakeDriver) Install(ctx context.Context, _ Recipe, _ func(string)) error {
	if d.installGate != nil {
		select {
		case <-d.installGate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}
func (d *fakeDriver) Start(ctx context.Context, _ Recipe, alias string, _ func(string)) (Runtime, error) {
	d.mu.Lock()
	d.started = append(d.started, alias)
	d.mu.Unlock()
	if d.startGate != nil {
		select {
		case <-d.startGate:
		case <-ctx.Done():
			return Runtime{}, ctx.Err()
		}
	}
	return Runtime{Alias: alias, URL: "http://worker"}, nil
}
func (d *fakeDriver) Stop(_ context.Context, r Recipe, _ Runtime) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.stopped = append(d.stopped, r.ID)
	if d.stopError {
		return errors.New("worker could not be stopped")
	}
	return nil
}
func (d *fakeDriver) Discover(context.Context, Recipe, string) (Runtime, bool) {
	return Runtime{}, false
}
func testManager(t *testing.T, d *fakeDriver) *Manager {
	t.Helper()
	m, err := NewManager(t.TempDir(), d)
	if err != nil {
		t.Fatal(err)
	}
	m.resources = func() Resources { return Resources{32768, 32768, 200000} }
	m.restoring = false
	m.Refresh(context.Background())
	return m
}
func addDeployment(m *Manager, id, phase string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.deployments[id] = &Deployment{Alias: id, RecipeID: id, Installed: true, Phase: phase}
}
func awaitJob(t *testing.T, m *Manager, j *Job) Job {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		value, _ := m.Job(j.ID)
		if value.State != "running" {
			return value
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("job did not finish")
	return Job{}
}
func awaitPhase(t *testing.T, m *Manager, id, phase string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m.mu.Lock()
		got := m.deployments[id].Phase
		m.mu.Unlock()
		if got == phase {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("%s did not reach %s", id, phase)
}

func TestPlanProtectsBusyModels(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen35", "ready")
	addDeployment(m, "qwen3", "ready")
	_, _, release, err := m.Lease("qwen3", "chat")
	if err != nil {
		t.Fatal(err)
	}
	p, _ := m.Plan("sd-turbo")
	if p.CanFit || len(p.Evict) != 0 {
		t.Fatalf("protected models offered for eviction: %+v", p)
	}
	release()
	p, _ = m.Plan("sd-turbo")
	if p.Fits || !p.CanFit || len(p.Evict) != 2 {
		t.Fatalf("expected both evictions: %+v", p)
	}
}

func TestConcurrentStartsReserveBeforeWeightsLoad(t *testing.T) {
	d := &fakeDriver{startGate: make(chan struct{})}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "stopped")
	addDeployment(m, "musicgen", "stopped")
	j, err := m.Start("qwen35", nil)
	if err != nil {
		t.Fatal(err)
	}
	awaitPhase(t, m, "qwen35", "starting")
	k, err := m.Start("musicgen", []string{"qwen35"})
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, k); got.State != "error" {
		t.Fatalf("overcommitted GPU: %+v", got)
	}
	close(d.startGate)
	if got := awaitJob(t, m, j); got.State != "done" {
		t.Fatal(got.Detail)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.started) != 1 {
		t.Fatalf("started %v", d.started)
	}
}

func TestConcurrentDownloadsReserveDisk(t *testing.T) {
	d := &fakeDriver{installGate: make(chan struct{})}
	m := testManager(t, d)
	r, _ := recipeByID("qwen35")
	m.resources = func() Resources { return Resources{32768, 32768, int64(r.Disk + 2048)} }
	j, err := m.Install("qwen35", false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.Install("qwen3", false, nil); err == nil {
		t.Fatal("concurrent download exceeded disk budget")
	}
	close(d.installGate)
	awaitJob(t, m, j)
}

func TestRAMAdmissionAppliesToStart(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen35", "stopped")
	m.resources = func() Resources { return Resources{4096, 4096, 200000} }
	j, err := m.Start("qwen35", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "error" {
		t.Fatal("start bypassed RAM limit")
	}
}

func TestLeasePreventsStopAndIsIdempotent(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen3", "ready")
	_, _, release, err := m.Lease("qwen3", "chat")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.Stop("qwen3"); err == nil {
		t.Fatal("stopped active request")
	}
	release()
	release()
	j, err := m.Stop("qwen3")
	if err != nil {
		t.Fatal(err)
	}
	awaitJob(t, m, j)
	if m.deployments["qwen3"].Active != 0 {
		t.Fatal("release was not idempotent")
	}
}

func TestFailedStopRetainsAllocation(t *testing.T) {
	m := testManager(t, &fakeDriver{stopError: true})
	addDeployment(m, "qwen35", "ready")
	j, err := m.Stop("qwen35")
	if err != nil {
		t.Fatal(err)
	}
	awaitJob(t, m, j)
	p, _ := m.Plan("musicgen")
	if p.CanFit || p.Reserved != 4608 {
		t.Fatalf("lost uncertain allocation: %+v", p)
	}
}

func TestDeploymentStateSurvivesRestart(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen3", "ready")
	m.deployments["qwen3"].Desired = true
	m.deployments["qwen3"].Active = 1
	if err := m.saveLocked(); err != nil {
		t.Fatal(err)
	}
	n, err := NewManager(m.stateDir, &fakeDriver{})
	if err != nil {
		t.Fatal(err)
	}
	if !n.deployments["qwen3"].Desired || !n.deployments["qwen3"].Installed || n.deployments["qwen3"].Active != 0 {
		t.Fatal("deployment intent was not restored")
	}
}

func TestLegacyPinsDoNotBlockPlansOrBypassConsent(t *testing.T) {
	d := &fakeDriver{}
	dir := t.TempDir()
	state := `[{"alias":"qwen35","recipe_id":"qwen35","installed":true,"pinned":true}]`
	path := filepath.Join(dir, "deployments.json")
	if err := os.WriteFile(path, []byte(state), 0600); err != nil {
		t.Fatal(err)
	}
	m, err := NewManager(dir, d)
	if err != nil {
		t.Fatal(err)
	}
	m.restoring = false
	m.Refresh(context.Background())
	m.deployments["qwen35"].Phase = "ready"
	m.resources = func() Resources { return Resources{32768, 32768, 200000} }
	addDeployment(m, "musicgen", "stopped")
	p, err := m.Plan("musicgen")
	if err != nil || p.Fits || !p.CanFit || len(p.Evict) != 1 || p.Evict[0] != "qwen35" {
		t.Fatalf("legacy pin blocked the plan: %+v %v", p, err)
	}
	j, err := m.Start("musicgen", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "error" || len(d.stopped) != 0 {
		t.Fatal("eviction occurred without explicit consent")
	}
	j, err = m.Start("musicgen", []string{"qwen35"})
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "done" || len(d.stopped) != 1 || d.stopped[0] != "qwen35" {
		t.Fatalf("approved eviction failed: %+v", got)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(data, &entries); err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if _, ok := entry["pinned"]; ok {
			t.Fatal("legacy pin persisted after saving")
		}
	}
}

func TestRestartStopsUnhealthySurvivorsBeforeAdmission(t *testing.T) {
	d := &fakeDriver{stopError: true}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "stopped")
	m.deployments["qwen35"].Desired = true
	m.Restore(context.Background())
	p, _ := m.Plan("musicgen")
	if p.CanFit || p.Reserved != 4608 {
		t.Fatalf("unhealthy survivor was not reserved: %+v", p)
	}
}

func TestApplicationVRAMIsReservedNotForeign(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	// The store's applications hold 2.5 GiB that nvidia-smi reports as used.
	m.mu.Lock()
	m.gpu.Used, m.gpu.Free = 1024+2560, 10240-1024-2560
	m.mu.Unlock()
	p, _ := m.Plan("qwen35")
	if p.Reason != "Other applications are using GPU memory. Release it and plan again." {
		t.Fatalf("unreported application memory should block as foreign: %+v", p)
	}
	m.SetApplicationVRAM(2560, -1)
	p, _ = m.Plan("qwen35")
	if !p.Fits || p.Reserved != 2560 {
		t.Fatalf("reported application memory should be reserved: %+v", p)
	}
}

func TestIdleApplicationsYieldTheGPUToAModel(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen35", "ready")
	m.SetApplicationVRAM(3072, -1)
	m.mu.Lock()
	m.gpu.Used, m.gpu.Free = 1024+3072, 10240-1024-3072
	m.mu.Unlock()
	p, _ := m.Plan("sd-turbo")
	// Stopping qwen35 frees 4608 MiB; the measured free memory still lacks 512 MiB.
	if !p.CanFit || !p.YieldApps || len(p.Evict) != 1 || p.Evict[0] != "qwen35" || p.YieldMiB != 512 {
		t.Fatalf("idle applications should yield only what the model still lacks: %+v", p)
	}
	m.SetApplicationVRAM(0, -1)
	m.mu.Lock()
	m.gpu.Used, m.gpu.Free = 1024, 10240-1024
	m.mu.Unlock()
	p, _ = m.Plan("sd-turbo")
	if p.YieldApps {
		t.Fatalf("no applications hold the GPU: %+v", p)
	}
}

func TestApplicationsYieldBeforeAModelStops(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen35", "ready")
	m.SetApplicationVRAM(3072, -1)
	m.mu.Lock()
	m.gpu.Used, m.gpu.Free = 1024+3072+4608, 10240-1024-3072-4608
	m.mu.Unlock()
	small, _ := m.recipeByID("qwen35-small")
	p, _ := m.Plan("qwen35-small")
	// Budget 8704 MiB, reserved 7680 MiB: the model lacks its size minus 1024 MiB, which the apps can give.
	if !p.CanFit || p.Fits || !p.YieldApps || len(p.Evict) != 0 || p.YieldMiB != small.VRAM-1024 {
		t.Fatalf("idle applications should move to CPU before qwen35 stops: %+v", p)
	}
	// The start plans without the applications: before they give memory back, it stops the model instead.
	addDeployment(m, "qwen35-small", "stopped")
	j, err := m.Start("qwen35-small", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "error" {
		t.Fatalf("a start must not count on memory the applications have not given back: %+v", got)
	}
	// The gateway moved enough apps to CPU: the start fits with qwen35 still running.
	m.SetApplicationVRAM(3072-p.YieldMiB, -1)
	j, err = m.Start("qwen35-small", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "done" {
		t.Fatalf("the start should fit after the applications yield: %+v", got)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deployments["qwen35"].Phase != "ready" {
		t.Fatalf("qwen35 should keep running: %s", m.deployments["qwen35"].Phase)
	}
}

func TestApplicationVRAMSurvivesARestart(t *testing.T) {
	dir := t.TempDir()
	m, err := NewManager(dir, &fakeDriver{})
	if err != nil {
		t.Fatal(err)
	}
	m.SetApplicationVRAM(3072, -1)
	again, err := NewManager(dir, &fakeDriver{})
	if err != nil {
		t.Fatal(err)
	}
	if again.appVRAM != 3072 {
		t.Fatalf("restarted service forgot the applications' GPU memory: %d", again.appVRAM)
	}
}

// The plan the person approved counted on idle applications and a busy model; by the time the start
// runs the applications kept the GPU and the model went idle. The start must not stop that model.
func TestStartStopsOnlyApprovedModels(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	addDeployment(m, "qwen3", "ready")
	addDeployment(m, "whisper-small-315cfd00", "ready")
	addDeployment(m, "sd-turbo", "stopped")
	m.mu.Lock()
	m.deployments["qwen3"].LastUsed = time.Now().Add(-time.Hour)
	m.deployments["whisper-small-315cfd00"].LastUsed = time.Now()
	m.deployments["whisper-small-315cfd00"].Active = 1
	m.mu.Unlock()
	m.SetApplicationVRAM(2048, -1)
	p, _ := m.Plan("sd-turbo")
	if !p.CanFit || !p.YieldApps || len(p.Evict) != 1 || p.Evict[0] != "qwen3" {
		t.Fatalf("expected qwen3 plus idle applications: %+v", p)
	}
	m.mu.Lock()
	m.deployments["whisper-small-315cfd00"].Active = 0
	m.mu.Unlock()
	j, err := m.Start("sd-turbo", p.Evict)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "error" || !strings.Contains(got.Detail, "whisper-small-315cfd00") {
		t.Fatalf("the start should refuse to stop a model the plan did not list: %+v", got)
	}
	d.mu.Lock()
	stopped := append([]string(nil), d.stopped...)
	d.mu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(stopped) != 0 || m.deployments["qwen3"].Phase != "ready" || m.deployments["whisper-small-315cfd00"].Phase != "ready" {
		t.Fatalf("no model may stop on a refused start: stopped %v", stopped)
	}
}

// After the applications gave back their memory, the approved plan runs and stops only what it listed.
func TestStartRunsTheApprovedPlan(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	addDeployment(m, "qwen3", "ready")
	addDeployment(m, "whisper-small-315cfd00", "ready")
	addDeployment(m, "sd-turbo", "stopped")
	m.mu.Lock()
	m.deployments["qwen3"].LastUsed = time.Now().Add(-time.Hour)
	m.deployments["whisper-small-315cfd00"].Active = 1
	m.mu.Unlock()
	m.SetApplicationVRAM(2048, -1)
	p, _ := m.Plan("sd-turbo")
	m.SetApplicationVRAM(2048-p.YieldMiB-1, -1)
	j, err := m.Start("sd-turbo", p.Evict)
	if err != nil {
		t.Fatal(err)
	}
	if got := awaitJob(t, m, j); got.State != "done" {
		t.Fatalf("the approved plan should run: %+v", got)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.stopped) != 1 || d.stopped[0] != "qwen3" {
		t.Fatalf("only qwen3 should stop: %v", d.stopped)
	}
}

// Busy or loading applications cannot move to CPU: the plan counts only the idle ones.
func TestPlanCountsOnlyIdleApplications(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	addDeployment(m, "qwen35", "ready")
	m.mu.Lock()
	m.gpu.Used, m.gpu.Free = 1024+3072+4608, 10240-1024-3072-4608
	m.mu.Unlock()
	m.SetApplicationVRAM(3072, 3072)
	if p, _ := m.Plan("qwen35-small"); !p.YieldApps || len(p.Evict) != 0 {
		t.Fatalf("idle applications should make room: %+v", p)
	}
	m.SetApplicationVRAM(3072, 1024)
	if p, _ := m.Plan("qwen35-small"); p.YieldApps && len(p.Evict) == 0 {
		t.Fatalf("the plan counted busy applications as freeable: %+v", p)
	} else if !p.CanFit || len(p.Evict) != 1 || p.Evict[0] != "qwen35" {
		t.Fatalf("with one idle application qwen35 must stop: %+v", p)
	}
	m.SetApplicationVRAM(3072, 0)
	if p, _ := m.Plan("qwen35-small"); p.YieldApps {
		t.Fatalf("no application is idle: %+v", p)
	}
	again, err := NewManager(m.stateDir, &fakeDriver{})
	if err != nil {
		t.Fatal(err)
	}
	if again.appVRAM != 3072 || again.appIdle != 0 {
		t.Fatalf("restarted service lost the idle figure: %d %d", again.appVRAM, again.appIdle)
	}
}

func TestReconcileRestartsDeploymentRestoreCouldNotStop(t *testing.T) {
	d := &fakeDriver{stopError: true}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "stopped")
	m.deployments["qwen35"].Desired = true
	m.Restore(context.Background())
	if m.deployments["qwen35"].Phase != "unhealthy" {
		t.Fatalf("phase = %s", m.deployments["qwen35"].Phase)
	}
	// The first pass only schedules the retry; the engine may still be starting.
	m.Reconcile(context.Background())
	if len(d.started) != 0 {
		t.Fatal("retried before the delay")
	}
	d.mu.Lock()
	d.stopError = false
	d.mu.Unlock()
	m.mu.Lock()
	if _, owed := m.retries["qwen35"]; !owed {
		t.Fatal("Restore did not record the start it owes")
	}
	m.retries["qwen35"] = restoreRetry{next: time.Now().Add(-time.Second)}
	m.mu.Unlock()
	m.Reconcile(context.Background())
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m.mu.Lock()
		phase := m.deployments["qwen35"].Phase
		m.mu.Unlock()
		if phase == "ready" {
			break
		}
		time.Sleep(time.Millisecond)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deployments["qwen35"].Phase != "ready" || !m.deployments["qwen35"].Desired {
		t.Fatalf("not restarted: %+v", *m.deployments["qwen35"])
	}
}

func TestReconcileLeavesUnownedUnhealthyAlone(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "unhealthy")
	m.deployments["qwen35"].Desired = true
	m.Reconcile(context.Background())
	if len(d.stopped) != 0 || len(d.started) != 0 {
		t.Fatalf("touched a deployment Restore did not own: stopped %v started %v", d.stopped, d.started)
	}
}

func TestReconcileRetriesFailedRestoreStartUntilAPersonStops(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "stopped")
	m.deployments["qwen35"].Desired = true
	m.Restore(context.Background())
	waitPhase := func(want string) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			m.mu.Lock()
			phase := m.deployments["qwen35"].Phase
			m.mu.Unlock()
			if phase == want {
				return
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatalf("phase never became %s", want)
	}
	waitPhase("ready")
	// The engine fails after the restart: the start the service owed failed.
	// (retryRestores is called directly: the fake driver discovers no runtime.)
	m.mu.Lock()
	m.deployments["qwen35"].Phase = "error"
	m.deployments["qwen35"].Desired = false
	m.retries["qwen35"] = restoreRetry{next: time.Now().Add(-time.Second)}
	m.mu.Unlock()
	m.retryRestores(context.Background())
	waitPhase("ready")
	m.retryRestores(context.Background())
	m.mu.Lock()
	_, owed := m.retries["qwen35"]
	m.mu.Unlock()
	if owed {
		t.Fatal("retry kept after the deployment was ready")
	}
	// A person's stop ends the retries.
	m.mu.Lock()
	m.retries["qwen35"] = restoreRetry{next: time.Now().Add(-time.Second)}
	m.mu.Unlock()
	j, err := m.Stop("qwen35")
	if err != nil {
		t.Fatal(err)
	}
	awaitJob(t, m, j)
	m.retryRestores(context.Background())
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deployments["qwen35"].Phase != "stopped" {
		t.Fatalf("restarted after a person stopped it: %s", m.deployments["qwen35"].Phase)
	}
}

func TestRetryRestoreLeavesSharedEngineOfAnotherDeployment(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	m.catalog.mu.Lock()
	m.catalog.entries["img-a"] = Recipe{ID: "img-a", Engine: "image"}
	m.catalog.entries["img-b"] = Recipe{ID: "img-b", Engine: "image"}
	m.catalog.mu.Unlock()
	addDeployment(m, "img-a", "error")
	addDeployment(m, "img-b", "ready")
	m.mu.Lock()
	m.retries["img-a"] = restoreRetry{next: time.Now().Add(-time.Second)}
	m.mu.Unlock()
	m.retryRestores(context.Background())
	d.mu.Lock()
	stopped, started := len(d.stopped), len(d.started)
	d.mu.Unlock()
	if stopped != 0 || started != 0 {
		t.Fatalf("touched the shared engine: stopped %d, started %d", stopped, started)
	}
	m.mu.Lock()
	_, owed := m.retries["img-a"]
	m.mu.Unlock()
	if owed {
		t.Fatal("retry kept while another deployment uses the engine")
	}
}

func TestStartEndsRestoreRetry(t *testing.T) {
	d := &fakeDriver{}
	m := testManager(t, d)
	addDeployment(m, "qwen35", "error")
	m.mu.Lock()
	m.retries["qwen35"] = restoreRetry{next: time.Now().Add(time.Hour)}
	m.mu.Unlock()
	j, err := m.Start("qwen35", nil)
	if err != nil {
		t.Fatal(err)
	}
	awaitJob(t, m, j)
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, owed := m.retries["qwen35"]; owed {
		t.Fatal("retry kept after a person started it")
	}
}
