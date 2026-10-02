package main

import (
	"encoding/json"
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
		if len(catalog.all()) < 18 {
			t.Fatal("catalog expansion missing", intel, len(catalog.all()))
		}
		for _, r := range catalog.all() {
			if (r.Engine == "openvino") != intel {
				t.Fatal("foreign runtime recipe leaked into catalog", r.ID)
			}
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
