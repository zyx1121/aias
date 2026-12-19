package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

type DockerDriver struct {
	Compose string
	mu      sync.Mutex
	client  *http.Client
	// exec and smi are the only two places the driver leaves the process.
	// Tests replace them to record the exact docker arguments.
	exec dockerExec
	smi  func(ctx context.Context) ([]byte, error)
}

type dockerExec func(ctx context.Context, env []string, progress func(string), args []string) (string, error)

func NewDockerDriver(compose string) *DockerDriver {
	return &DockerDriver{Compose: compose, client: &http.Client{Timeout: 15 * time.Minute}, exec: runDocker, smi: runNvidiaSMI}
}

func (d *DockerDriver) command(ctx context.Context, env []string, progress func(string), args ...string) (string, error) {
	return d.exec(ctx, env, progress, args)
}

func runNvidiaSMI(ctx context.Context) ([]byte, error) {
	return exec.CommandContext(ctx, "nvidia-smi", "--query-gpu=name,memory.total,memory.used,memory.free", "--format=csv,noheader,nounits").Output()
}

func runDocker(ctx context.Context, env []string, progress func(string), args []string) (string, error) {
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Env = append(os.Environ(), env...)
	var tail bytes.Buffer
	writer := &lineWriter{progress: progress, tail: &tail}
	cmd.Stdout = writer
	cmd.Stderr = writer
	err := cmd.Run()
	if err != nil {
		return tail.String(), fmt.Errorf("docker %s: %w: %s", args[0], err, tail.String())
	}
	return tail.String(), nil
}

// Docker build output is unbounded. Keep only a small diagnostic tail.
type lineWriter struct {
	mu       sync.Mutex
	progress func(string)
	tail     *bytes.Buffer
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	n := len(p)
	if len(p) > 4000 {
		p = p[len(p)-4000:]
	}
	w.tail.Write(p)
	if w.tail.Len() > 8000 {
		b := append([]byte(nil), w.tail.Bytes()[w.tail.Len()-4000:]...)
		w.tail.Reset()
		w.tail.Write(b)
	}
	if w.progress != nil {
		lines := strings.FieldsFunc(string(p), func(r rune) bool { return r == '\n' || r == '\r' })
		if len(lines) > 0 {
			w.progress(lines[len(lines)-1])
		}
	}
	return n, nil
}

func (d *DockerDriver) compose(ctx context.Context, env []string, progress func(string), args ...string) (string, error) {
	return d.command(ctx, env, progress, append([]string{"compose", "-f", d.Compose, "--progress", "plain"}, args...)...)
}

func (d *DockerDriver) Stats(ctx context.Context) (GPU, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := d.smi(ctx)
	if err != nil {
		return GPU{}, errors.New("NVIDIA GPU is unavailable")
	}
	fields := strings.Split(strings.Split(strings.TrimSpace(string(out)), "\n")[0], ",")
	if len(fields) != 4 {
		return GPU{}, errors.New("unexpected GPU inventory")
	}
	values := make([]int, 3)
	for i := range values {
		values[i], err = strconv.Atoi(strings.TrimSpace(fields[i+1]))
		if err != nil {
			return GPU{}, err
		}
	}
	return GPU{Name: strings.TrimSpace(fields[0]), Total: values[0], Used: values[1], Free: values[2]}, nil
}

func (d *DockerDriver) Install(ctx context.Context, r Recipe, progress func(string)) error {
	progress("Preparing the " + r.Engine + " runtime")
	if r.Engine == "image" || r.Engine == "audio" || r.Engine == "nemo" {
		if _, err := d.compose(ctx, nil, progress, "build", r.Engine); err != nil {
			return err
		}
	} else {
		if _, err := d.compose(ctx, nil, progress, "pull", r.Engine); err != nil {
			return err
		}
	}
	if r.Engine == "ollama" {
		if _, err := d.compose(ctx, nil, progress, "up", "-d", "ollama"); err != nil {
			return err
		}
		if err := waitHTTP(ctx, "http://ollama:11434/api/version", time.Minute); err != nil {
			return err
		}
		body, _ := json.Marshal(map[string]any{"model": r.Model})
		req, _ := http.NewRequestWithContext(ctx, "POST", "http://ollama:11434/api/pull", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		resp, err := d.client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return responseError(resp)
		}
		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 4096), 1<<20)
		for scanner.Scan() {
			var p struct {
				Status    string `json:"status"`
				Error     string `json:"error"`
				Completed int64  `json:"completed"`
				Total     int64  `json:"total"`
			}
			if json.Unmarshal(scanner.Bytes(), &p) != nil {
				continue
			}
			if p.Error != "" {
				return errors.New(p.Error)
			}
			if p.Total > 0 {
				progress(fmt.Sprintf("%s %.0f%%", p.Status, 100*float64(p.Completed)/float64(p.Total)))
			} else {
				progress(p.Status)
			}
		}
		return scanner.Err()
	}
	// Download inside the model runtime, where the existing shared HF cache lives.
	// Values are JSON arguments, never interpolated shell commands.
	params := map[string]any{"repo_id": r.Model, "max_workers": 4}
	if r.Revision != "" {
		params["revision"] = r.Revision
	}
	if r.Engine == "image" {
		params["allow_patterns"] = []string{"*.json", "*.txt", "*.model", "*/model.fp16.safetensors", "*/diffusion_pytorch_model.fp16.safetensors"}
	} else if r.Engine == "nemo" {
		params["allow_patterns"] = []string{"*.nemo"}
	} else if r.Engine == "audio" {
		params["allow_patterns"] = []string{"state_dict.bin", "compression_state_dict.bin"}
	} else if r.Maturity == "compatible" {
		params["allow_patterns"] = []string{"*.json", "*.safetensors", "*.model", "*.txt", "*.jinja", "*.tiktoken"}
		params["ignore_patterns"] = []string{"*/*"}
	} else {
		params["ignore_patterns"] = []string{"*.pth", "*.bin", "original/*", "*.gguf"}
	}
	encoded, _ := json.Marshal(params)
	code := "import json,sys; from huggingface_hub import snapshot_download; snapshot_download(**json.loads(sys.argv[1]))"
	if r.Engine == "audio" {
		helper := "t5-base"
		if r.ID == "audiogen" {
			helper = "t5-large"
		}
		code += "; snapshot_download(" + strconv.Quote(helper) + ", allow_patterns=['config.json','tokenizer.json','spiece.model','model.safetensors'])"
	}
	name := "aias-pull-" + randomToken()[:10]
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		d.command(cleanup, nil, nil, "rm", "-f", name)
	}()
	progress("Downloading model files from Hugging Face")
	_, err := d.compose(ctx, nil, progress, "run", "--rm", "--no-deps", "-T", "--name", name, "--entrypoint", "python3", r.Engine, "-c", code, string(encoded))
	return err
}

func responseError(resp *http.Response) error {
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2000))
	return fmt.Errorf("runtime returned %d: %s", resp.StatusCode, string(data))
}

func postJSON(ctx context.Context, url string, payload any, timeout time.Duration) (*http.Response, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	return (&http.Client{Timeout: timeout}).Do(req)
}

func waitHTTP(ctx context.Context, url string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	client := &http.Client{Timeout: 5 * time.Second}
	for {
		req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
		resp, err := client.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("runtime did not become ready: %w", ctx.Err())
		case <-time.After(2 * time.Second):
		}
	}
}

func (d *DockerDriver) waitWorker(ctx context.Context, runtime Runtime, path string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	client := &http.Client{Timeout: 5 * time.Second}
	for {
		req, _ := http.NewRequestWithContext(ctx, "GET", runtime.URL+path, nil)
		resp, err := client.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		state, err := d.command(ctx, nil, nil, "inspect", "--format", "{{.State.Running}}", runtime.Container)
		if err != nil {
			return err
		}
		if strings.TrimSpace(state) != "true" {
			logs, _ := d.command(ctx, nil, nil, "logs", "--tail", "12", runtime.Container)
			return errors.New("worker exited before becoming ready: " + logs)
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("runtime did not become ready: %w", ctx.Err())
		case <-time.After(2 * time.Second):
		}
	}
}

func (d *DockerDriver) Start(ctx context.Context, r Recipe, alias string, progress func(string)) (Runtime, error) {
	if r.Engine == "ollama" {
		if _, err := d.compose(ctx, nil, progress, "up", "-d", "ollama"); err != nil {
			return Runtime{}, err
		}
		if err := waitHTTP(ctx, "http://ollama:11434/api/version", time.Minute); err != nil {
			return Runtime{}, err
		}
		progress("Loading the model into GPU memory")
		resp, err := postJSON(ctx, "http://ollama:11434/api/generate", map[string]any{"model": r.Model, "keep_alive": -1, "stream": false, "options": map[string]any{"num_ctx": r.Context}}, 10*time.Minute)
		if err != nil {
			return Runtime{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return Runtime{}, responseError(resp)
		}
		io.Copy(io.Discard, resp.Body)
		return Runtime{Alias: alias, URL: "http://ollama:11434", Container: "aias-ollama-1"}, nil
	}
	if r.Engine == "vllm" {
		name := "aias-store-" + alias
		gpu, err := d.Stats(ctx)
		if err != nil {
			return Runtime{}, err
		}
		util := float64(r.VRAM) / float64(gpu.Total)
		args := []string{"run", "-d", "--no-deps", "--name", name, "--label", "aias.store=" + alias, "--label", "aias.engine=vllm", "--label", "aias.model=" + r.Model, "vllm", "--model=" + r.Model, "--served-model-name=" + r.Model, "--max-model-len=" + strconv.Itoa(r.Context), fmt.Sprintf("--gpu-memory-utilization=%.3f", util), "--kv-cache-memory=536870912", "--max-num-seqs=2", "--enforce-eager"}
		if r.ID == resolvedID(r.HFRepo) {
			args = append(args, "--dtype=half", "--load-format=safetensors")
		}
		if r.Revision != "" {
			args = append(args, "--revision="+r.Revision)
		}
		if hasCapability(r, "vision") {
			args = append(args, `--limit-mm-per-prompt={"image":1,"video":0}`, `--mm-processor-kwargs={"size":{"longest_edge":262144,"shortest_edge":65536}}`)
		}
		if hasCapability(r, "transcription") {
			args = append(args, "--max-num-batched-tokens=2048")
			for i, s := range args {
				if strings.HasPrefix(s, "--kv-cache-memory=") {
					args[i] = "--kv-cache-memory=450000000"
				}
			}
		}
		// Only a previous container with this exact owned name may be replaced.
		d.command(ctx, nil, nil, "rm", "-f", name)
		if _, err = d.compose(ctx, nil, progress, args...); err != nil {
			return Runtime{}, err
		}
		runtime := Runtime{Alias: alias, URL: "http://" + name + ":8000", Container: name}
		progress("Loading weights and warming up vLLM")
		if err = d.waitWorker(ctx, runtime, "/v1/models", 15*time.Minute); err != nil {
			cleanup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			d.command(cleanup, nil, nil, "rm", "-f", name)
			return Runtime{}, err
		}
		return runtime, nil
	}
	port := map[string]string{"image": "8300", "audio": "8200", "nemo": "8100"}[r.Engine]
	if port == "" {
		return Runtime{}, errors.New("unsupported runtime")
	}
	progress("Checking the inference worker image")
	if _, err := d.compose(ctx, nil, progress, "build", r.Engine); err != nil {
		return Runtime{}, err
	}
	env := []string{strings.ToUpper(r.Engine) + "_MODEL=" + r.Model, strings.ToUpper(r.Engine) + "_REVISION=" + r.Revision}
	if _, err := d.compose(ctx, env, progress, "up", "-d", "--force-recreate", r.Engine); err != nil {
		return Runtime{}, err
	}
	runtime := Runtime{Alias: alias, URL: "http://" + r.Engine + ":" + port, Container: "aias-" + r.Engine + "-1"}
	progress("Loading the model into GPU memory")
	if err := d.waitWorker(ctx, runtime, "/health", 10*time.Minute); err != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		d.compose(cleanup, nil, nil, "stop", r.Engine)
		return Runtime{}, err
	}
	return runtime, nil
}

func (d *DockerDriver) Stop(ctx context.Context, r Recipe, runtime Runtime) error {
	name := runtime.Container
	if name == "" {
		name = "aias-" + r.Engine + "-1"
		if r.Engine == "vllm" {
			name = "aias-store-" + r.ID
		}
	}
	state, err := d.command(ctx, nil, nil, "inspect", "--format", "{{.State.Running}}", name)
	if err != nil {
		missing := strings.ToLower(state)
		if strings.Contains(missing, "no such object") || strings.Contains(missing, "no such container") {
			return nil
		}
		return err
	}
	if strings.TrimSpace(state) == "false" {
		return nil
	}
	if r.Engine == "ollama" {
		// Ollama restarts with Docker. A container that has just started holds no model
		// but refuses connections for a moment; wait for it instead of failing the stop.
		if err := waitHTTP(ctx, "http://ollama:11434/api/version", 30*time.Second); err != nil {
			return err
		}
		resp, err := postJSON(ctx, "http://ollama:11434/api/generate", map[string]any{"model": r.Model, "keep_alive": 0}, time.Minute)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode == 404 {
			return nil
		}
		if resp.StatusCode != 200 {
			return responseError(resp)
		}
		io.Copy(io.Discard, resp.Body)
		return nil
	}
	if r.Engine == "vllm" {
		if runtime.Container == "" {
			runtime.Container = "aias-store-" + r.ID
		}
		_, err := d.command(ctx, nil, nil, "rm", "-f", runtime.Container)
		return err
	}
	_, err = d.compose(ctx, nil, nil, "stop", r.Engine)
	return err
}

func (d *DockerDriver) Discover(ctx context.Context, r Recipe, alias string) (Runtime, bool) {
	var runtime Runtime
	if r.Engine == "ollama" {
		req, _ := http.NewRequestWithContext(ctx, "GET", "http://ollama:11434/api/ps", nil)
		resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
		if err != nil {
			return Runtime{}, false
		}
		defer resp.Body.Close()
		var data struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		if json.NewDecoder(resp.Body).Decode(&data) != nil {
			return Runtime{}, false
		}
		for _, model := range data.Models {
			if model.Name == r.Model {
				return Runtime{Alias: alias, URL: "http://ollama:11434", Container: "aias-ollama-1"}, true
			}
		}
		return Runtime{}, false
	}
	if r.Engine == "vllm" {
		runtime = Runtime{Alias: alias, URL: "http://aias-store-" + alias + ":8000", Container: "aias-store-" + alias}
	} else {
		port := map[string]string{"image": "8300", "audio": "8200", "nemo": "8100"}[r.Engine]
		runtime = Runtime{Alias: alias, URL: "http://" + r.Engine + ":" + port, Container: "aias-" + r.Engine + "-1"}
		out, err := d.command(ctx, nil, nil, "inspect", "--format", "{{json .Config.Env}}", runtime.Container)
		if err != nil || !strings.Contains(out, strings.ToUpper(r.Engine)+"_MODEL="+r.Model) {
			return Runtime{}, false
		}
	}
	path := "/health"
	if r.Engine == "vllm" {
		path = "/v1/models"
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	if waitHTTP(ctx, runtime.URL+path, 4*time.Second) != nil {
		return Runtime{}, false
	}
	return runtime, true
}
