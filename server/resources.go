package main

import "errors"

type Resources struct {
	RAMTotal     int64
	RAMAvailable int64
	DiskFree     int64
}

func resourcesFromInventory(h map[string]any) Resources {
	ram, _ := h["runtime_ram"].(map[string]any)
	disk, _ := h["storage"].(map[string]any)
	total, _ := ram["total_bytes"].(int64)
	available, _ := ram["available_bytes"].(int64)
	free, _ := disk["free_bytes"].(int64)
	return Resources{total >> 20, available >> 20, free >> 20}
}

func holdsResources(d *Deployment) bool {
	return d.Phase == "ready" || d.Phase == "starting" || d.Phase == "stopping" || d.Phase == "unhealthy"
}

// Admission holds the manager mutex across both the check and reservation.
// Count pending work even before nvidia-smi and /proc reflect its allocation.
func (m *Manager) storageLocked(r Recipe) error {
	if m.resources == nil {
		return errors.New("hardware inventory is unavailable")
	}
	free := m.resources().DiskFree
	reserved := int64(2048 + r.Disk)
	for _, d := range m.deployments {
		if d.Phase == "installing" {
			other, _ := m.recipeByID(d.RecipeID)
			reserved += int64(other.Disk)
		}
	}
	if free < reserved {
		return errors.New("not enough free disk space for the model, runtime and concurrent downloads")
	}
	return nil
}

func (m *Manager) ramFitsLocked(r Recipe, evict []string) bool {
	if m.resources == nil {
		return false
	}
	resources := m.resources()
	reserved, pending, freed := int64(r.RAM), int64(r.RAM), int64(0)
	for _, d := range m.deployments {
		if !holdsResources(d) {
			continue
		}
		other, _ := m.recipeByID(d.RecipeID)
		if contains(evict, d.Alias) {
			freed += int64(other.RAM)
			continue
		}
		reserved += int64(other.RAM)
		if d.Phase == "starting" {
			pending += int64(other.RAM)
		}
	}
	reserve := int64(1024)
	if m.gpu.Shared {
		reserve = 4096
	}
	return reserved+reserve <= resources.RAMTotal && pending+reserve <= resources.RAMAvailable+freed
}
