package main

import (
	"encoding/json"
	"os"
	"runtime"
	"strings"
	"time"
)

func hardwareInventory(path, stateDir string, gpu GPU) map[string]any {
	host := map[string]any{}
	if data, err := os.ReadFile(path); err == nil {
		json.Unmarshal([]byte(strings.TrimPrefix(string(data), "\ufeff")), &host)
		if info, err := os.Stat(path); err == nil {
			host["age_seconds"] = time.Since(info.ModTime()).Seconds()
		}
	}
	totalDisk, free := runtimeDisk(stateDir)
	virtualFree := free
	hostVerified := false
	var hostTotal, hostFree int64
	var hostDevice string
	if disks, ok := host["disks"].([]any); ok {
		for _, entry := range disks {
			if d, ok := entry.(map[string]any); ok && d["device"] == host["data_drive"] {
				if f, ok := d["free_bytes"].(float64); ok {
					if int64(f) < free {
						free = int64(f)
					}
					hostVerified = true
					hostFree = int64(f)
					hostDevice, _ = d["device"].(string)
					if total, ok := d["total_bytes"].(float64); ok {
						hostTotal = int64(total)
					}
				}
			}
		}
	}
	cpu := host["cpu"]
	if cpu == nil {
		cpu = map[string]any{"name": runtime.GOARCH, "threads": runtime.NumCPU()}
	}
	ram := host["ram"]
	if ram == nil {
		ram = runtimeMemory()
	}
	npu := host["npu"]
	if npu == nil {
		npu = []any{}
	}
	return map[string]any{"host": host, "cpu": cpu, "ram": ram, "runtime_ram": runtimeMemory(), "gpu": gpu, "npu": npu, "storage": map[string]any{"free_bytes": free, "virtual_free_bytes": virtualFree, "total_bytes": totalDisk, "host_verified": hostVerified, "host_total_bytes": hostTotal, "host_free_bytes": hostFree, "host_device": hostDevice}, "backends": []map[string]any{{"id": "nvidia-cuda", "available": gpu.Total > 0 && !gpu.Shared}, {"id": "intel-openvino", "available": gpu.Backend == "openvino"}, {"id": "cpu", "available": false, "reason": "Backend planned."}}}
}
