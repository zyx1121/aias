package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type nativeProcess struct {
	cmd     *exec.Cmd
	done    chan struct{}
	runtime Runtime
}
type NativeDriver struct {
	mu                                  sync.Mutex
	state, python, worker, device, name string
	processes                           map[string]*nativeProcess
	job                                 syscall.Handle
}

func newNativeDriver(state string) (Driver, error) {
	var probe struct {
		Device string `json:"device"`
		Name   string `json:"name"`
	}
	data, err := os.ReadFile(env("AIAS_OPENVINO_PROBE", filepath.Join(state, "..", "openvino.json")))
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(data, &probe); err != nil {
		return nil, err
	}
	if probe.Device != "GPU" || probe.Name == "" {
		return nil, errors.New("Intel GPU validation is missing")
	}
	d := &NativeDriver{state: state, python: os.Getenv("AIAS_PYTHON"), worker: os.Getenv("AIAS_OPENVINO_WORKER"), device: probe.Device, name: probe.Name, processes: map[string]*nativeProcess{}}
	if d.python == "" || d.worker == "" {
		return nil, errors.New("OpenVINO paths are missing")
	}
	// Windows closes this handle on service exit, killing only our workers.
	handle, _, err := kernel32.NewProc("CreateJobObjectW").Call(0, 0)
	if handle == 0 {
		return nil, err
	}
	d.job = syscall.Handle(handle)
	var limits struct {
		PerProcess, PerJob                             int64
		Flags                                          uint32
		MinWorking, MaxWorking                         uintptr
		Active                                         uint32
		Affinity                                       uintptr
		Priority, Scheduling                           uint32
		IO                                             [6]uint64
		ProcessMemory, JobMemory, PeakProcess, PeakJob uintptr
	}
	limits.Flags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	ok, _, err := kernel32.NewProc("SetInformationJobObject").Call(handle, 9, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		syscall.CloseHandle(d.job)
		return nil, err
	}
	return d, nil
}

func (d *NativeDriver) attach(cmd *exec.Cmd) error {
	process, err := syscall.OpenProcess(0x0100|0x0001, false, uint32(cmd.Process.Pid))
	if err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		return err
	}
	defer syscall.CloseHandle(process)
	ok, _, err := kernel32.NewProc("AssignProcessToJobObject").Call(uintptr(d.job), uintptr(process))
	if ok == 0 {
		cmd.Process.Kill()
		cmd.Wait()
		return err
	}
	return nil
}
func (d *NativeDriver) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, d.python, append([]string{"-u", d.worker}, args...)...)
	cmd.Env = append(os.Environ(), "HF_HUB_DISABLE_PROGRESS_BARS=1", "TOKENIZERS_PARALLELISM=false")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	return cmd
}
func (d *NativeDriver) Stats(context.Context) (GPU, error) {
	memory := runtimeMemory()
	total, _ := memory["total_bytes"].(int64)
	free, _ := memory["available_bytes"].(int64)
	if total == 0 {
		return GPU{}, errors.New("cannot read system memory")
	}
	return GPU{Name: d.name, Total: int(total >> 20), Used: int((total - free) >> 20), Free: int(free >> 20), Shared: true, Backend: "openvino"}, nil
}
func (d *NativeDriver) Install(ctx context.Context, r Recipe, progress func(string)) error {
	if r.Engine != "openvino" {
		return errors.New("this node requires an OpenVINO recipe")
	}
	cmd := d.command(ctx, "download", "--repo", r.Model, "--revision", r.Revision, "--cache", filepath.Join(d.state, "hf-cache"))
	var tail bytes.Buffer
	cmd.Stdout = &lineWriter{progress: progress, tail: &tail}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return err
	}
	if err := d.attach(cmd); err != nil {
		return err
	}
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("model download failed: %w: %s", err, tail.String())
	}
	return nil
}
func (d *NativeDriver) Start(ctx context.Context, r Recipe, alias string, progress func(string)) (Runtime, error) {
	if r.Engine != "openvino" {
		return Runtime{}, errors.New("unsupported Intel recipe")
	}
	d.mu.Lock()
	if _, ok := d.processes[alias]; ok {
		d.mu.Unlock()
		return Runtime{}, errors.New("worker already exists")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		d.mu.Unlock()
		return Runtime{}, err
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	rt := Runtime{Alias: alias, Token: randomToken(), Port: port, URL: "http://127.0.0.1:" + strconv.Itoa(port)}
	logFile, err := os.OpenFile(filepath.Join(d.state, "workers", alias+".log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		d.mu.Unlock()
		return Runtime{}, err
	}
	// Lifetime is owned by the driver, not the finite start job's context.
	cmd := d.command(context.Background(), "serve", "--repo", r.Model, "--revision", r.Revision, "--cache", filepath.Join(d.state, "hf-cache"), "--device", d.device, "--port", strconv.Itoa(port), "--context", strconv.Itoa(r.Context))
	cmd.Env = append(cmd.Env, "AIAS_WORKER_TOKEN="+rt.Token)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err = cmd.Start(); err == nil {
		err = d.attach(cmd)
	}
	if err != nil {
		logFile.Close()
		d.mu.Unlock()
		return Runtime{}, err
	}
	process := &nativeProcess{cmd: cmd, done: make(chan struct{}), runtime: rt}
	d.processes[alias] = process
	d.mu.Unlock()
	go func() { cmd.Wait(); logFile.Close(); close(process.done) }()
	progress("Loading weights on the Intel GPU")
	if err = d.waitReady(ctx, process, r, 5*time.Minute); err != nil {
		d.Stop(context.Background(), r, rt)
		return Runtime{}, err
	}
	return rt, nil
}
func (d *NativeDriver) Stop(ctx context.Context, r Recipe, rt Runtime) error {
	d.mu.Lock()
	alias := rt.Alias
	if alias == "" {
		alias = r.ID
	}
	p := d.processes[alias]
	d.mu.Unlock()
	if p == nil {
		return nil
	}
	select {
	case <-p.done:
	default:
		p.cmd.Process.Kill()
	}
	select {
	case <-p.done:
	case <-ctx.Done():
		return ctx.Err()
	}
	d.mu.Lock()
	delete(d.processes, alias)
	d.mu.Unlock()
	return nil
}
func (d *NativeDriver) Discover(ctx context.Context, r Recipe, alias string) (Runtime, bool) {
	d.mu.Lock()
	p := d.processes[alias]
	d.mu.Unlock()
	if p == nil {
		return Runtime{}, false
	}
	select {
	case <-p.done:
		return Runtime{}, false
	default:
	}
	return p.runtime, d.waitReady(ctx, p, r, 3*time.Second) == nil
}

func (d *NativeDriver) waitReady(ctx context.Context, p *nativeProcess, r Recipe, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	client := &http.Client{Timeout: 2 * time.Second}
	for {
		req, _ := http.NewRequestWithContext(ctx, "GET", p.runtime.URL+"/health", nil)
		req.Header.Set("Authorization", "Bearer "+p.runtime.Token)
		resp, err := client.Do(req)
		if err == nil {
			var identity struct{ Model, Revision string }
			decodeErr := json.NewDecoder(resp.Body).Decode(&identity)
			resp.Body.Close()
			if resp.StatusCode == 200 && decodeErr == nil && identity.Model == r.Model && identity.Revision == r.Revision {
				return nil
			}
		}
		select {
		case <-p.done:
			return errors.New("OpenVINO worker exited before becoming ready; inspect the worker log")
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}
