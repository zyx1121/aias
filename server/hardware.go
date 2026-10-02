package main

import (
	"encoding/json"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func linuxMemory() map[string]any {
	out := map[string]any{}
	data, _ := os.ReadFile("/proc/meminfo")
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		n, _ := strconv.ParseInt(fields[1], 10, 64)
		if fields[0] == "MemTotal:" {
			out["total_bytes"] = n * 1024
		}
		if fields[0] == "MemAvailable:" {
			out["available_bytes"] = n * 1024
		}
	}
	return out
}

func hardwareInventory(path, stateDir string, gpu GPU) map[string]any {
	host := map[string]any{}
	if data, err := os.ReadFile(path); err == nil {
		json.Unmarshal([]byte(strings.TrimPrefix(string(data), "\ufeff")), &host)
		if info, err := os.Stat(path); err == nil {
			host["age_seconds"] = time.Since(info.ModTime()).Seconds()
		}
	}
	var disk syscall.Statfs_t
	syscall.Statfs(stateDir, &disk)
	free := int64(disk.Bavail) * disk.Bsize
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
		ram = linuxMemory()
	}
	npu := host["npu"]
	if npu == nil {
		npu = []any{}
	}
	return map[string]any{"host": host, "cpu": cpu, "ram": ram, "runtime_ram": linuxMemory(), "gpu": gpu, "npu": npu, "storage": map[string]any{"free_bytes": free, "virtual_free_bytes": virtualFree, "total_bytes": int64(disk.Blocks) * disk.Bsize, "host_verified": hostVerified, "host_total_bytes": hostTotal, "host_free_bytes": hostFree, "host_device": hostDevice}, "backends": []map[string]any{{"id": "nvidia-cuda", "available": gpu.Total > 0}, {"id": "intel-openvino", "available": false, "reason": "Backend planned; hardware validation required."}, {"id": "cpu", "available": false, "reason": "Backend planned."}}}
}
