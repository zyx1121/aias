package main

// Store ordering is a resource snapshot, not admission consent. Starting a model
// still uses Plan and the atomic scheduler, including explicit eviction approval.
func (m *Manager) availabilityLocked() map[string]string {
	result := map[string]string{}
	if m.resources == nil {
		return result
	}
	resources := m.resources()
	ramReserve, budget := int64(1024), m.gpu.Total-1536
	if m.gpu.Shared {
		ramReserve, budget = 4096, m.gpu.Total-4096
	}
	var ramReserved, ramPending int64
	diskPending, vramReserved := int64(2048), m.reservedLocked()
	for _, d := range m.deployments {
		r, _ := m.recipeByID(d.RecipeID)
		if holdsResources(d) {
			ramReserved += int64(r.RAM)
		}
		if d.Phase == "starting" {
			ramPending += int64(r.RAM)
		}
		if d.Phase == "installing" {
			diskPending += int64(r.Disk)
		}
	}
	for _, r := range m.catalog.all() {
		d := m.deployments[r.ID]
		switch {
		case d != nil && d.Phase == "ready":
			result[r.ID] = "ready"
		case m.gpuError != "" || m.gpu.Total == 0 || resources.RAMTotal == 0:
			result[r.ID] = "unavailable"
		case int64(r.RAM)+ramReserve > resources.RAMTotal || (!m.gpu.Shared && r.VRAM > budget):
			result[r.ID] = "too-large"
		case (d == nil || !d.Installed) && int64(r.Disk)+diskPending > resources.DiskFree:
			result[r.ID] = "disk-full"
		default:
			fits := ramReserved+int64(r.RAM)+ramReserve <= resources.RAMTotal && ramPending+int64(r.RAM)+ramReserve <= resources.RAMAvailable
			if !m.gpu.Shared {
				fits = fits && m.gpu.Used-vramReserved <= 1536 && vramReserved+r.VRAM <= budget && m.gpu.Free >= r.VRAM+512
			}
			for _, other := range m.deployments {
				or, _ := m.recipeByID(other.RecipeID)
				if (r.Engine == "audio" || r.Engine == "image" || r.Engine == "nemo") && or.Engine == r.Engine && holdsResources(other) {
					fits = false
				}
			}
			if fits && !m.restoring {
				result[r.ID] = "fits"
			} else {
				result[r.ID] = "needs-room"
			}
		}
	}
	return result
}
