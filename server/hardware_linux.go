package main

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

func runtimeMemory() map[string]any {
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

func runtimeDisk(path string) (int64, int64) {
	var disk syscall.Statfs_t
	if syscall.Statfs(path, &disk) != nil {
		return 0, 0
	}
	return int64(disk.Blocks) * disk.Bsize, int64(disk.Bavail) * disk.Bsize
}
