package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHardwareSeparatesHostDiskFromVirtualCapacity(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "hardware.json")
	if err := os.WriteFile(path, []byte(`{"data_drive":"C:","disks":[{"device":"D:","total_bytes":1000,"free_bytes":900},{"device":"C:","total_bytes":100,"free_bytes":20}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	hardware := hardwareInventory(path, dir, GPU{})
	storage := hardware["storage"].(map[string]any)
	if storage["host_device"] != "C:" || storage["host_total_bytes"] != int64(100) || storage["host_free_bytes"] != int64(20) || storage["host_verified"] != true {
		t.Fatal("wrong host disk", storage)
	}
	if storage["free_bytes"] != int64(20) || storage["total_bytes"].(int64) <= 100 || storage["virtual_free_bytes"].(int64) <= 20 {
		t.Fatal("virtual capacity or admission limit was overwritten", storage)
	}
	missing := hardwareInventory(filepath.Join(dir, "missing"), dir, GPU{})["storage"].(map[string]any)
	if missing["host_verified"] != false || missing["host_total_bytes"] != int64(0) {
		t.Fatal("missing host inventory was presented as measured", missing)
	}
}
