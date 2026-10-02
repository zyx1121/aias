package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

func main() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	dir := filepath.Dir(exe)
	args := `-NoProfile -ExecutionPolicy Bypass -File "` + filepath.Join(dir, "scripts", "open.ps1") + `" -AppDir "` + dir + `"`
	if strings.Contains(strings.ToLower(filepath.Base(exe)), "-setup") || (len(os.Args) > 1 && strings.EqualFold(os.Args[1], "setup")) {
		args += " -Setup"
	}
	shell := syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
	result, _, _ := shell.Call(0, uintptr(unsafe.Pointer(wide("runas"))), uintptr(unsafe.Pointer(wide("powershell.exe"))), uintptr(unsafe.Pointer(wide(args))), uintptr(unsafe.Pointer(wide(dir))), 1)
	if result <= 32 {
		syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide("AIAS setup needs administrator access. Open AIAS again to continue."))), uintptr(unsafe.Pointer(wide("AIAS"))), 0x10)
	}
}
