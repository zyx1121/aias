# AIAS applications

The TypeScript gateway preserves the existing Go model API and adds a curated Spaces catalog, application lifecycle, resource admission, and authenticated web-service routing. The catalog includes MagicPrompt, Anime Remove Background, and batch-validated local adaptations of simple Transformers pipeline Spaces. Source and model revisions, licenses, and measured Hugging Face likes are in [NOTICE.md](NOTICE.md).

Applications run in Linux containers on Windows WSL 2, on the NVIDIA GPU when the host has one and on CPU otherwise (see GPU below). NVIDIA reuses the existing `aias` Docker daemon. Intel keeps native OpenVINO inference and uses the independent `aias-applications` distro for applications. Do not start another WSL Docker daemon concurrently. The original Intel model executable is not replaced by a standalone application-gateway deployment. Windows security settings remain enabled. A native Gradio trial was rejected by Application Control on a pandas extension, which is why the delivered application runtime is a Linux container.

## Lifecycle

`POST /api/v1/apps/{id}/start` installs the packaged immutable image, downloads pinned model artifacts into an app-specific volume, loads the model, warms it up, and marks the app ready after a private health check. Supported stages are preparation, download, load, ready, stopping, and failure. Repeated starts are idempotent; cancellation waits for owned work to stop. Stop retains the cache; uninstall removes only that application's labeled data volume. Desired running state survives gateway restarts. Failed cleanup retains the resource reservation. Periodic health checks remove stale ready states.

The Windows host and Docker VM memory budgets are both checked. Application reservations and pending model starts share the host RAM budget. Each app has a four-core CPU limit, a 4 GiB memory and swap limit, a process limit, a read-only root filesystem, and an isolated writable data volume. No worker receives the Docker socket or the store's credentials. A running application joins only its own internal Docker network, created in isolated gateway mode (Docker 28 or later): it has no route to the internet, to the host or to another application. A small door container (`workers/door.py`) joins that network and the default bridge, publishes the loopback port and copies TCP bytes to the application. Downloads happen only in the preparation container, before the application starts. Models are never evicted by application admission.

## GPU

The CUDA application image carries the CUDA 12 build of torch (2.8.0+cu128) and onnxruntime-gpu 1.26.0. CUDA and cuDNN come with torch, so the host needs only the NVIDIA driver. NVIDIA hosts download it at setup. The MSI carries the CPU image (torch 2.8.0+cpu, onnxruntime 1.26.0), which Intel hosts use and which never gets the GPU.

- **Placement**: an app gets the GPU (`--gpus all`, `AIAS_GPU=1`) when the model service runs on an NVIDIA GPU and the app's VRAM fits beside the models' reservations. The default is 1024 MiB per app (`vram_mib`); made apps reserve 0. Otherwise it runs on CPU with a reason: `no-gpu`, `gpu-full` or `no-framework`. An Intel GPU shares system memory and is never given to applications.
- **No edits to an app's code** (`workers/accelerator.py`): an import hook gives onnxruntime sessions the CUDA provider and transformers pipelines device 0, unless the app names its own. Raw torch code keeps the device its author chose, and the app reports `app-chose-cpu`.
- **Shared VRAM**: the gateway reports the GPU apps' total with `PUT /api/v1/applications/gpu`. The model service counts it as reserved and saves it as `applications-gpu.json` in its state directory, so a restarted service plans around the apps before the next report. An app that reports CPU reserves nothing.
- **Models first**: when a model start needs memory that idle GPU apps hold, the plan sets `yield_apps` and the gateway restarts those apps on CPU (reason `gpu-full`) before the start. An app serving a request keeps the GPU.
- **Limits**: the 4 GiB memory limit stays. A picture over 25 MP on GPU, or 12.5 MP on CPU, is refused at once (`workers/guard.py`). An app the kernel killed for memory starts again, at most once per 10 minutes.
- **Page**: a running app shows 用顯示卡, or 用 CPU with the reason, from what the app reports in `/health`.

## Make an application

A signed-in person describes an app in one sentence on the store's Make page. The gateway asks the writer model for one Gradio `app.py`, checks that its interface builds in a container with no network, and on failure sends the error back to the writer once. The app is then stored under the gateway state (`made/<id>.json`), prepared with no network and started like any other application. A later sentence changes the same app; the writer sees the earlier requests and the current source.

A made app is a front end. Its back end is the store's chat model: the app imports `store.ask` or `store.stream`, which call `store:8080` on its own internal network. The door answers there, accepts only `POST /v1/chat/completions`, one request at a time, at most 1,024 output tokens, and forwards it to the model with the store's inference key. The app never holds a key and has no other route out. When the model is stopped, the app shows that it must be started; the store's GPU admission is unchanged.

Gateway configuration:

| Field | Meaning |
| --- | --- |
| `writer` | `{kind: "anthropic" \| "openai", url, model}`. The key is the `AIAS_WRITER_KEY` environment variable, or the file at `keyFile`, readable only by the service account. Without it the Make page reports that no writer is set up. |
| `model` | `{name}` uses the store's own model through the control plane on `aias_default`. `{name, url, extra}` sends to another OpenAI-compatible endpoint, with its key in `AIAS_MODEL_KEY` or the file at `keyFile`. |

The writer runs only while an app is made or changed. Nothing an app's user types is sent to it.

### The store's look

Every application is mounted with the store's look from `workers/kit.py`: the same colours, corners, type sizes and fonts as the web store (ui.zyx.tw tokens), light only, with Gradio's footer removed. The dark values repeat the light ones, so a dark system setting changes nothing. Inter and Noto Sans TC are baked into the image and served by each app under `/aias-kit`, because apps have no network. Made apps never set a theme; the writer is told so. An original Space that brings its own theme or css keeps it and only stays light.

## Routing and authentication

The gateway listens on Windows `127.0.0.1:11402`, forwarding model traffic to the existing Go service on port 11400 with its original Host header. Public portproxy forwards 11401 to 11402. Applications use `app-<id>.<node-domain>` and have no public worker ports; the gateway reaches each one through its door. Local launches receive a separate loopback gateway port.

Management requires the existing store login. Opening an app exchanges a 30-second, single-use ticket for an app-bound, HttpOnly cookie. Public cookies are Secure and host-only. App requests never forward the store cookie or inference Authorization header to the worker. Origins are checked, upstream Set-Cookie and CORS headers are discarded, and generated Gradio output URLs retain the public application host. These two packages use HTTP and SSE; WebSocket applications are not yet supported.

The service signs into the local Go API using the development account for read-only resource accounting. If that account is changed, set `AIAS_ADMIN_USERNAME` and `AIAS_ADMIN_PASSWORD` in the gateway's protected service environment. These values are never forwarded to application containers. Browser authentication still uses the caller's own session.

## Build and validate

Run only on the development sandbox or CI:

```sh
npm ci
npm test
docker build -f Dockerfile -t aias-apps:development ..
python3 test-image.py aias-apps:development
```

Run the image command from the repository root instead when using `-f apps/Dockerfile .`. `test-image.py` requires Pillow, creates uniquely named temporary containers and volumes, verifies unauthenticated rejection, actual prompt and PNG outputs, two cached starts, and concurrent requests, and cleans up only its own resources. The integration tests cover host/origin isolation, single-use app tickets, credential stripping, model proxy preservation, stop, restart, and uninstall. Windows MSI CI checks the packaged signed Node runtime, gateway, catalog, and launch page without provisioning WSL on the runner.

The image has 2 variants from the same Dockerfile. `--build-arg VARIANT=cuda` (the default, tag `aias-apps:sha-<commit>`) carries CUDA builds of torch and onnxruntime for NVIDIA hosts. `--build-arg VARIANT=cpu` (tag `aias-apps:sha-<commit>-cpu`) carries CPU builds from `requirements/runtime-linux-cpu.txt`; the gateway never gives its apps the GPU. The MSI contains the verified CPU image archive, not model weights, because an MSI cabinet file must stay under 2 GB. NVIDIA hosts download the CUDA image at setup: `scripts/package-application-images.sh` builds both images and splits the CUDA archive into release assets (see `docs/install.md`). Package updates use an immutable git-SHA image tag. Adding a Space requires reviewing its source and dependencies, pinning artifacts, porting cloud-specific behavior, and passing real inference and restart tests on the target hosts. Arbitrary Hub repositories never become executable configuration.

## Batch discovery and promotion

The operator pipeline finds popular Spaces, inspects pinned Python source through the Python AST without importing it, and identifies a single explicit Transformers pipeline or qualifies the Space to run as itself (see Original Spaces). It excludes credential/environment access, remote inference clients, cloud GPU decorators, explicit GPU requirements, custom system packages, unknown dependencies, dynamic model selection, and multi-model workflows. Missing evidence is an exclusion, not proof of compatibility.

A recognized pipeline Space is adapted to the shared local Gradio UI for its model and task. Its original Python code, launch commands, and dependency installation scripts never execute. This is a local adaptation of a simple model interface, not a byte-for-byte copy of arbitrary Space frontends. Model access, architecture, tokenizer configuration, license, and weight size are checked before testing. Model and Space revisions remain pinned. Safetensors are preferred; legacy PyTorch state dictionaries use the pinned PyTorch runtime with `weights_only=True` and no custom model code.

### Original Spaces

A Space that no shared UI covers may run its own code instead. The scanner qualifies it only when all of these hold: Gradio 5 or newer, an `app_file` that is a plain `.py` name, 5 or fewer Python files, no Dockerfile or system packages, an open license (not `other` or unknown), no adult content, requirement lines that name packages and versions only (no pip options, URLs or paths), and source with no environment or key access, no remote inference clients, no `spaces` GPU queue, no shell or `exec`. The Space must be running on Hugging Face CPU hardware.

Its code runs only in containers. Preparation reaches the network through the door's proxy, which allows the Hub, PyPI and the PyTorch index and logs every refused host. It downloads the pinned Space, installs the requirements over the image's PyTorch in a virtual environment on the app volume, in the CUDA image swapping `onnxruntime==X` (1.19 to 1.26) for `onnxruntime-gpu==X` and `torch*+cpu` for `+cu128`, in the CPU image keeping them as pinned (an environment prepared for one image is prepared again for the other), and imports the app once so it downloads its weights. Serving has no network at all, so a Space that downloads inside its handler fails validation instead of failing for a user.

The validator runs each original on its own, never sharing a result between Spaces. Round 1 installs from the requirements and records `/data/lock.json`: the exact packages (`pip freeze`) and the commit of every model the app downloaded. Round 2 reinstalls from that lock with `--no-deps`, checks that no model changed, restarts and runs again. Each round reads the app's `/gradio_api/info` and finishes one real call, with a generated picture or sound for file inputs. The catalog accepts an original only with that lock, so a user installs what was validated, on the same image. A model that changed upstream since validation stops preparation with its name. `launch()` styling options (`theme`, `css`, `head` and similar) are kept when the installed Gradio accepts them at mount time; `allowed_paths` is limited to the Space's own source.

Run on the isolated development sandbox, never the user's working PC:

```sh
cd apps
npm ci && npm run build
node dist/scan.js /path/to/scan 1000
docker build -f Dockerfile -t aias-apps:development ..
node dist/validate.js /path/to/scan/candidates.json /path/to/validated.json aias-apps:development
```

The scanner saves candidates, per-Space reasons, counts, and revision-keyed source caches. The validator tests actual inference, private worker authentication, HTML, two launches, and cached restart in bounded containers. Equivalent pipeline specifications share one inference result because they execute identical packaged code and weights; each Space retains its own identity, cache, title, and URL. A failed runtime never enters the output catalog. Promotion copies the validated output to `catalog-validated.json`, reviews its changes, and includes it in CI and the next immutable package. Repeating the batch needs no individual application recipe edits. No scanner or diagnostic controls are exposed in the UI.

Installed applications also appear in Models, mixed with model deployments and ordered with ready services first. The same cards support start, stop, open, and confirmed removal. The store loads applications incrementally.
