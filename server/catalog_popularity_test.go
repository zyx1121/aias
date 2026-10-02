package main

import "testing"

func TestDownloadMetadataPersistsWithoutChangingPinnedRecipes(t *testing.T) {
	dir := t.TempDir()
	catalog, err := newCatalog(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := catalog.get("qwen3")
	if err = catalog.updateDownloads(map[string]int64{before.HFRepo: 123456, "unknown/model": 999999}); err != nil {
		t.Fatal(err)
	}
	if err = catalog.updateDownloads(map[string]int64{before.HFRepo: -1}); err != nil {
		t.Fatal(err)
	}
	copy := catalog.downloads()
	copy[before.HFRepo] = 0
	reloaded, err := newCatalog(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	after, _ := reloaded.get("qwen3")
	if after.Revision != before.Revision || after.VRAM != before.VRAM || after.Maturity != before.Maturity {
		t.Fatal("popularity changed deployment settings")
	}
	if values := reloaded.downloads(); values[before.HFRepo] != 123456 || len(values) != 1 {
		t.Fatal(values)
	}
}
