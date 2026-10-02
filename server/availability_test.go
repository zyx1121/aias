package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBundledCatalogIsPinnedAndBackendSpecific(t *testing.T) {
	var bundled []Recipe
	if err := json.Unmarshal(extraCatalog, &bundled); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, r := range bundled {
		if seen[r.ID] || !validResolvedRecipe(r, r.Engine == "openvino") || len(r.ID) > 63 {
			t.Fatalf("invalid bundled recipe: %s", r.ID)
		}
		seen[r.ID] = true
	}
	for _, intel := range []bool{false, true} {
		catalog, err := newCatalog(t.TempDir(), intel)
		if err != nil {
			t.Fatal(err)
		}
		want := 32
		if intel {
			want = 18
		}
		if len(catalog.all()) != want {
			t.Fatal("catalog expansion missing", intel, len(catalog.all()), want)
		}
		for _, r := range catalog.all() {
			if (r.Engine == "openvino") != intel {
				t.Fatal("foreign runtime recipe leaked into catalog", r.ID)
			}
		}
	}
}

func TestCatalogRetainsVerificationOnlyForTheTestedRevision(t *testing.T) {
	var bundled []Recipe
	if err := json.Unmarshal(extraCatalog, &bundled); err != nil {
		t.Fatal(err)
	}
	var tested Recipe
	for _, r := range bundled {
		if r.Engine == "vllm" && r.Maturity == "verified" {
			tested = r
			break
		}
	}
	if tested.ID == "" {
		t.Fatal("missing verified GPU recipe")
	}
	for _, sameRevision := range []bool{true, false} {
		dir := t.TempDir()
		saved := tested
		saved.Maturity = "experimental"
		if !sameRevision {
			saved.Revision = strings.Repeat("a", 40)
		}
		data, err := json.Marshal([]Recipe{saved})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "recipes.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
		catalog, err := newCatalog(dir, false)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := catalog.get(tested.ID)
		if (got.Maturity == "verified") != sameRevision || got.Revision != saved.Revision {
			t.Fatalf("verification or deployment revision changed: %+v", got)
		}
	}
}

func TestStoreAvailabilityRespectsResourcesWithoutEvicting(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	states := func() map[string]string { return m.Snapshot()["availability"].(map[string]string) }
	if states()["qwen3"] != "fits" {
		t.Fatal(states())
	}
	addDeployment(m, "qwen35", "ready")
	if states()["qwen35"] != "ready" || states()["sd-turbo"] != "needs-room" {
		t.Fatal(states())
	}
	m.resources = func() Resources { return Resources{32768, 20000, 1000} }
	if states()["qwen3"] != "disk-full" || states()["qwen35"] != "ready" {
		t.Fatal("disk or ready state", states())
	}
	m.resources = func() Resources { return Resources{2000, 1500, 200000} }
	if states()["qwen3"] != "too-large" {
		t.Fatal("RAM capacity ignored")
	}
	if len(m.jobs) != 0 || m.deployments["qwen35"].Phase != "ready" {
		t.Fatal("catalog inspection changed model state")
	}
}

func TestStoreAvailabilityCountsSharedMemoryOnceAndPendingWork(t *testing.T) {
	m := testManager(t, &fakeDriver{})
	catalog, err := newCatalog(m.stateDir, true)
	if err != nil {
		t.Fatal(err)
	}
	m.catalog = catalog
	m.gpu = GPU{Shared: true, Total: 32768, Used: 12000, Free: 20768}
	m.resources = func() Resources { return Resources{32768, 20768, 200000} }
	addDeployment(m, "qwen3", "ready")
	if m.Snapshot()["availability"].(map[string]string)["qwen25"] != "fits" {
		t.Fatal("Intel memory counted twice")
	}
	m.resources = func() Resources { return Resources{32768, 7000, 200000} }
	if m.Snapshot()["availability"].(map[string]string)["qwen25"] != "needs-room" {
		t.Fatal("OS memory reserve ignored")
	}
	m.deployments["qwen3"].Phase = "starting"
	m.resources = func() Resources { return Resources{32768, 10000, 200000} }
	if m.Snapshot()["availability"].(map[string]string)["qwen25"] != "needs-room" {
		t.Fatal("pending model memory ignored")
	}
}

func TestAvailabilityMatchesImmediateAdmission(t *testing.T) {
	for _, intel := range []bool{false, true} {
		m := testManager(t, &fakeDriver{})
		catalog, err := newCatalog(m.stateDir, intel)
		if err != nil {
			t.Fatal(err)
		}
		m.catalog = catalog
		for _, total := range []int{4096, 10240, 32768} {
			m.gpu = GPU{Shared: intel, Total: total, Free: total - 512, Used: 512}
			for _, available := range []int64{3000, 16000, 30000} {
				for _, disk := range []int64{1000, 60000, 200000} {
					m.resources = func() Resources { return Resources{32768, available, disk} }
					states := m.Snapshot()["availability"].(map[string]string)
					for _, recipe := range catalog.all() {
						plan, err := m.Plan(recipe.ID)
						if err != nil {
							t.Fatal(err)
						}
						if plan.Fits != (states[recipe.ID] == "fits") {
							t.Fatalf("store disagrees with admission: intel=%v total=%d available=%d disk=%d recipe=%s state=%s plan=%+v", intel, total, available, disk, recipe.ID, states[recipe.ID], plan)
						}
					}
				}
			}
		}
	}
}
