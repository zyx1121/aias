package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

// These tests pin the exact docker arguments each runtime produces today.
// They are the safety net for moving engine knowledge into adapters:
// a refactor must keep every line below byte for byte.

const composePrefix = "compose -f /c.yml --progress plain "

type dockerRecorder struct {
	calls   []string
	running string // answer to `inspect --format {{.State.Running}}`
	failure string // when set, `inspect` fails with this text
}

func newRecordedDriver(t *testing.T) (*DockerDriver, *dockerRecorder) {
	t.Helper()
	rec := &dockerRecorder{running: "false"}
	d := NewDockerDriver("/c.yml")
	d.exec = func(ctx context.Context, env []string, progress func(string), args []string) (string, error) {
		line := strings.Join(args, " ")
		if len(env) > 0 {
			line = "[" + strings.Join(env, " ") + "] " + line
		}
		rec.calls = append(rec.calls, line)
		if len(args) > 0 && args[0] == "inspect" {
			if rec.failure != "" {
				return rec.failure, errors.New("exit status 1")
			}
			return rec.running, nil
		}
		if len(args) > 0 && args[0] == "logs" {
			return "worker log", nil
		}
		return "", nil
	}
	d.smi = func(ctx context.Context) ([]byte, error) {
		return []byte("NVIDIA GeForce RTX 3080, 10240, 1024, 9216\n"), nil
	}
	return d, rec
}

func shortContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func noProgress(string) {}

func assertCalls(t *testing.T, got, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %d calls, want %d\ngot:\n%s\nwant:\n%s", len(got), len(want), strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("call %d differs\ngot:  %s\nwant: %s", i, got[i], want[i])
		}
	}
}

func TestDockerStatsParsesNvidiaSMI(t *testing.T) {
	d, _ := newRecordedDriver(t)
	gpu, err := d.Stats(shortContext(t))
	if err != nil {
		t.Fatal(err)
	}
	if gpu != (GPU{Name: "NVIDIA GeForce RTX 3080", Total: 10240, Used: 1024, Free: 9216}) {
		t.Fatalf("unexpected GPU %+v", gpu)
	}
	d.smi = func(ctx context.Context) ([]byte, error) { return nil, errors.New("missing") }
	if _, err := d.Stats(shortContext(t)); err == nil || err.Error() != "NVIDIA GPU is unavailable" {
		t.Fatalf("want the unavailable error, got %v", err)
	}
	d.smi = func(ctx context.Context) ([]byte, error) { return []byte("only, three, fields"), nil }
	if _, err := d.Stats(shortContext(t)); err == nil || err.Error() != "unexpected GPU inventory" {
		t.Fatalf("want the inventory error, got %v", err)
	}
}

func TestDockerStartVLLMCatalogRecipe(t *testing.T) {
	d, rec := newRecordedDriver(t)
	r, ok := recipeByID("qwen3")
	if !ok {
		t.Fatal("qwen3 recipe is missing")
	}
	if _, err := d.Start(shortContext(t), r, "qwen3", noProgress); err == nil {
		t.Fatal("the worker never answers in this test, Start must fail")
	}
	assertCalls(t, rec.calls, []string{
		"rm -f aias-store-qwen3",
		composePrefix + `run -d --no-deps --name aias-store-qwen3 --label aias.store=qwen3 --label aias.engine=vllm --label aias.model=Qwen/Qwen3-0.6B vllm --model=Qwen/Qwen3-0.6B --served-model-name=Qwen/Qwen3-0.6B --max-model-len=2048 --gpu-memory-utilization=0.300 --kv-cache-memory=536870912 --max-num-seqs=2 --enforce-eager --revision=c1899de289a04d12100db370d81485cdf75e47ca`,
		"inspect --format {{.State.Running}} aias-store-qwen3",
		"logs --tail 12 aias-store-qwen3",
		"rm -f aias-store-qwen3",
	})
}

func TestDockerStartVLLMResolvedVisionTranscription(t *testing.T) {
	d, rec := newRecordedDriver(t)
	r := Recipe{ID: resolvedID("org/model"), Engine: "vllm", Model: "org/model", HFRepo: "org/model", Capabilities: []string{"vision", "transcription"}, VRAM: 2048, Context: 1024}
	alias := r.ID
	if _, err := d.Start(shortContext(t), r, alias, noProgress); err == nil {
		t.Fatal("Start must fail without a worker")
	}
	name := "aias-store-" + alias
	assertCalls(t, rec.calls, []string{
		"rm -f " + name,
		composePrefix + `run -d --no-deps --name ` + name + ` --label aias.store=` + alias + ` --label aias.engine=vllm --label aias.model=org/model vllm --model=org/model --served-model-name=org/model --max-model-len=1024 --gpu-memory-utilization=0.200 --kv-cache-memory=450000000 --max-num-seqs=2 --enforce-eager --dtype=half --load-format=safetensors --limit-mm-per-prompt={"image":1,"video":0} --mm-processor-kwargs={"size":{"longest_edge":262144,"shortest_edge":65536}} --max-num-batched-tokens=2048`,
		"inspect --format {{.State.Running}} " + name,
		"logs --tail 12 " + name,
		"rm -f " + name,
	})
}

func TestDockerStartWorkerEngines(t *testing.T) {
	for _, engine := range []string{"image", "audio", "nemo"} {
		t.Run(engine, func(t *testing.T) {
			d, rec := newRecordedDriver(t)
			r := Recipe{ID: engine + "-x", Engine: engine, Model: "org/" + engine, Revision: "rev1"}
			if _, err := d.Start(shortContext(t), r, r.ID, noProgress); err == nil {
				t.Fatal("Start must fail without a worker")
			}
			upper := strings.ToUpper(engine)
			assertCalls(t, rec.calls, []string{
				composePrefix + "build " + engine,
				"[" + upper + "_MODEL=org/" + engine + " " + upper + "_REVISION=rev1] " + composePrefix + "up -d --force-recreate " + engine,
				"inspect --format {{.State.Running}} aias-" + engine + "-1",
				"logs --tail 12 aias-" + engine + "-1",
				composePrefix + "stop " + engine,
			})
		})
	}
}

func TestDockerStartRejectsUnknownEngine(t *testing.T) {
	d, rec := newRecordedDriver(t)
	_, err := d.Start(shortContext(t), Recipe{ID: "x", Engine: "mystery"}, "x", noProgress)
	if err == nil || err.Error() != "unsupported runtime" {
		t.Fatalf("want unsupported runtime, got %v", err)
	}
	if len(rec.calls) != 0 {
		t.Fatalf("an unknown engine must not run docker: %v", rec.calls)
	}
}

func TestDockerStartOllamaOpensTheRuntimeFirst(t *testing.T) {
	d, rec := newRecordedDriver(t)
	r, _ := recipeByID("qwen35")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, err := d.Start(ctx, r, "qwen35", noProgress); err == nil {
		t.Fatal("ollama is not reachable in this test, Start must fail")
	}
	assertCalls(t, rec.calls, []string{composePrefix + "up -d ollama"})
}

// installPull runs Install and returns every call plus the parsed pull parameters.
func installPull(t *testing.T, r Recipe) (calls []string, params map[string]any, code string) {
	t.Helper()
	d, rec := newRecordedDriver(t)
	if err := d.Install(shortContext(t), r, noProgress); err != nil {
		t.Fatal(err)
	}
	for _, call := range rec.calls {
		if !strings.Contains(call, "--entrypoint python3") {
			continue
		}
		rest := call[strings.Index(call, "-c ")+3:]
		code = rest[:strings.Index(rest, " {")]
		raw := rest[len(code)+1:]
		if err := json.Unmarshal([]byte(raw), &params); err != nil {
			t.Fatalf("pull parameters are not JSON: %v: %s", err, raw)
		}
	}
	return rec.calls, params, code
}

func patterns(v any) string {
	list, _ := v.([]any)
	out := make([]string, 0, len(list))
	for _, item := range list {
		out = append(out, item.(string))
	}
	return strings.Join(out, ",")
}

func TestDockerInstallImageBuildsThenPulls(t *testing.T) {
	r, _ := recipeByID("sd-turbo")
	calls, params, _ := installPull(t, r)
	if calls[0] != composePrefix+"build image" {
		t.Fatalf("image installs build first, got %s", calls[0])
	}
	if !strings.HasPrefix(calls[1], composePrefix+"run --rm --no-deps -T --name aias-pull-") {
		t.Fatalf("unexpected pull call %s", calls[1])
	}
	if !strings.Contains(calls[1], "--entrypoint python3 image -c ") {
		t.Fatalf("the pull runs inside the engine image: %s", calls[1])
	}
	if params["repo_id"] != "stabilityai/sd-turbo" || params["revision"] != "b261bac6fd2cf515557d5d0707481eafa0485ec2" || params["max_workers"] != float64(4) {
		t.Fatalf("unexpected params %v", params)
	}
	if got := patterns(params["allow_patterns"]); got != "*.json,*.txt,*.model,*/model.fp16.safetensors,*/diffusion_pytorch_model.fp16.safetensors" {
		t.Fatalf("unexpected image patterns %s", got)
	}
	last := calls[len(calls)-1]
	if !strings.HasPrefix(last, "rm -f aias-pull-") {
		t.Fatalf("the temporary container must be removed, got %s", last)
	}
}

func TestDockerInstallVLLMPullsThenFiltersFormats(t *testing.T) {
	r, _ := recipeByID("qwen3")
	calls, params, _ := installPull(t, r)
	if calls[0] != composePrefix+"pull vllm" {
		t.Fatalf("vllm installs pull the image, got %s", calls[0])
	}
	if got := patterns(params["ignore_patterns"]); got != "*.pth,*.bin,original/*,*.gguf" {
		t.Fatalf("unexpected ignore patterns %s", got)
	}
	if _, has := params["allow_patterns"]; has {
		t.Fatalf("a curated vllm recipe has no allow list: %v", params)
	}
}

func TestDockerInstallCompatibleRecipeOnlyTakesTopLevelSafetensors(t *testing.T) {
	r := Recipe{ID: "c", Engine: "vllm", Model: "org/c", HFRepo: "org/c", Maturity: "compatible"}
	_, params, _ := installPull(t, r)
	if got := patterns(params["allow_patterns"]); got != "*.json,*.safetensors,*.model,*.txt,*.jinja,*.tiktoken" {
		t.Fatalf("unexpected allow patterns %s", got)
	}
	if got := patterns(params["ignore_patterns"]); got != "*/*" {
		t.Fatalf("unexpected ignore patterns %s", got)
	}
	if _, has := params["revision"]; has {
		t.Fatalf("an empty revision must not be sent: %v", params)
	}
}

func TestDockerInstallAudioAlsoFetchesTheTextEncoder(t *testing.T) {
	for id, helper := range map[string]string{"musicgen": "t5-base", "audiogen": "t5-large"} {
		r, _ := recipeByID(id)
		_, params, code := installPull(t, r)
		if !strings.Contains(code, `snapshot_download("`+helper+`"`) {
			t.Fatalf("%s must also download %s: %s", id, helper, code)
		}
		if got := patterns(params["allow_patterns"]); got != "state_dict.bin,compression_state_dict.bin" {
			t.Fatalf("unexpected audio patterns %s", got)
		}
	}
	r, _ := recipeByID("diarization")
	_, params, _ := installPull(t, r)
	if got := patterns(params["allow_patterns"]); got != "*.nemo" {
		t.Fatalf("unexpected nemo patterns %s", got)
	}
}

func TestDockerStopCommands(t *testing.T) {
	t.Run("vllm removes the owned container", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		rec.running = "true"
		r := Recipe{ID: "m", Engine: "vllm"}
		if err := d.Stop(shortContext(t), r, Runtime{Alias: "m", Container: "aias-store-m"}); err != nil {
			t.Fatal(err)
		}
		assertCalls(t, rec.calls, []string{"inspect --format {{.State.Running}} aias-store-m", "rm -f aias-store-m"})
	})
	t.Run("vllm without a container name falls back to the recipe id", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		rec.running = "true"
		if err := d.Stop(shortContext(t), Recipe{ID: "m", Engine: "vllm"}, Runtime{Alias: "m"}); err != nil {
			t.Fatal(err)
		}
		assertCalls(t, rec.calls, []string{"inspect --format {{.State.Running}} aias-store-m", "rm -f aias-store-m"})
	})
	t.Run("worker engines stop their compose service", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		rec.running = "true"
		if err := d.Stop(shortContext(t), Recipe{ID: "x", Engine: "audio"}, Runtime{}); err != nil {
			t.Fatal(err)
		}
		assertCalls(t, rec.calls, []string{"inspect --format {{.State.Running}} aias-audio-1", composePrefix + "stop audio"})
	})
	t.Run("a stopped container is already stopped", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		if err := d.Stop(shortContext(t), Recipe{ID: "x", Engine: "image"}, Runtime{}); err != nil {
			t.Fatal(err)
		}
		assertCalls(t, rec.calls, []string{"inspect --format {{.State.Running}} aias-image-1"})
	})
	t.Run("a missing container is already stopped", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		rec.failure = "Error: No such object: aias-image-1"
		if err := d.Stop(shortContext(t), Recipe{ID: "x", Engine: "image"}, Runtime{}); err != nil {
			t.Fatalf("a missing container is not an error, got %v", err)
		}
		if len(rec.calls) != 1 {
			t.Fatalf("nothing else may run: %v", rec.calls)
		}
	})
	t.Run("any other inspect failure is reported", func(t *testing.T) {
		d, rec := newRecordedDriver(t)
		rec.failure = "Cannot connect to the Docker daemon"
		if err := d.Stop(shortContext(t), Recipe{ID: "x", Engine: "image"}, Runtime{}); err == nil {
			t.Fatal("a daemon failure must not look like a successful stop")
		}
	})
}

func TestDockerDiscoverChecksTheRunningEnvironment(t *testing.T) {
	d, rec := newRecordedDriver(t)
	r := Recipe{ID: "x", Engine: "image", Model: "org/image"}
	if _, ok := d.Discover(shortContext(t), r, "x"); ok {
		t.Fatal("a container with another model must not be adopted")
	}
	assertCalls(t, rec.calls, []string{"inspect --format {{json .Config.Env}} aias-image-1"})
}
