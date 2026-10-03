```
 █████╗ ██╗ █████╗ ███████╗
██╔══██╗██║██╔══██╗██╔════╝
███████║██║███████║███████╗
██╔══██║██║██╔══██║╚════██║
██║  ██║██║██║  ██║███████║
╚═╝  ╚═╝╚═╝╚═╝  ╚═╝╚══════╝
```

# aias

> A Windows AI app and model store: run models and curated Hugging Face Spaces locally.

`windows` · `go` · `next.js` · `docker` · `hugging-face`

[![CI](https://github.com/zyx1121/aias/actions/workflows/ci.yml/badge.svg)](https://github.com/zyx1121/aias/actions) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](#license)

AIAS turns an NVIDIA or Intel Windows PC into a local model host. Browse Hugging Face models and resolve compatible shared recipes, inspect the resource plan, and open a chat, image, or audio workspace after the model is ready. The same models are available through authenticated HTTP endpoints. Curated Spaces install as separate local applications and open their own web interfaces.

```json
GET /health
{"backend":"go","ok":true,"version":"0.4.0-dev.2"}
```

## What it does

- **Install a Windows host** with one MSI. NVIDIA uses resumable WSL provisioning, Docker, and CUDA containers. Intel uses a bundled Windows OpenVINO runtime with direct Arc GPU access. Model runtimes download on demand.
- **Inspect hardware** including Windows CPU, GPU, NPU candidates, memory, disks, and the memory and disk limits available to the selected runtime.
- **Browse Hugging Face** by chat, image, or audio category, with search and continuous loading, and install supported recipes. The bundled catalog starts with 32 NVIDIA and 18 Intel recipes, with pinned Hugging Face revisions. A background scanner expands it automatically from Hugging Face in batches of up to 1,500 candidates. Ready models and recipes that fit current resources appear first. The store is one continuous list: prepared models appear first, followed by additional Hub results without duplicates. Choosing an additional Hub model prepares its recipe internally before installation. Hardware capacity stays visible. Shared recipes cover additional chat, Whisper, Stable Diffusion, and SDXL repositories before installation.
- **Install applications** from the new Applications category. MagicPrompt expands image prompts; Anime Remove Background produces transparent PNGs. Both are reviewed, pinned Space adaptations with their own web interface, lifecycle, and CPU containers. Install opens a progress page and redirects to the app after model loading and warmup.
- **Share resources** between multiple models. Admission checks GPU, RAM, disk, pending starts and downloads; models serving requests are protected from eviction. Idle models are stopped only after explicit approval of a resource plan.

## Deploy

Download `aias-0.4.0-dev.2-x64.msi` from [GitHub Releases](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.2). This development build is unsigned. It targets an administrator account on Windows 11 x64 with a supported NVIDIA or Intel GPU, a current Windows driver, and sufficient disk space for the selected recipes. WSL 2 is required for NVIDIA inference and for application containers on both GPU vendors.

Run the MSI. Its launcher requests elevation and inspects hardware, selects the matching inference runtime, and starts the Go service and static Next.js app. If WSL needs a restart, setup registers a continuation task for the installing user. Open **AIAS** from the Start menu to continue setup or open the local login page.

The MSI contains the prebuilt service image, native Go executable, static web app, and Intel inference dependencies; it does not compile Go or Next.js on the target PC. Intel does not need Docker or WSL for inference. Docker engine images and model weights are installed only when a recipe is selected. The store URL is `http://127.0.0.1:11402`; the underlying Go model service remains on port 11400. The MSI also includes a signed Node.js runtime and a tested CPU application image. Intel applications use a dedicated `aias-applications` WSL distro; Intel model inference stays native.

For unattended installation, install the files and then provision under the Windows account that owns the WSL distro:

```powershell
msiexec /i aias-0.4.0-dev.2-x64.msi /qn /norestart
& "$env:ProgramFiles\AIAS Store\scripts\install.ps1"
```

Do not run WSL provisioning as `SYSTEM`; WSL distributions belong to a Windows user. Removing the MSI retains model data. Stop `aias-native` before uninstalling an Intel installation; use the included cleanup script to remove its scheduled tasks and model data completely. To remove the runtime and all models deliberately, run `scripts/uninstall.ps1` as the owning administrator before removing the MSI. The legacy v0.1 uninstaller also deletes the shared distro and must not be used as an upgrade step.

Public access requires a TLS gateway and an explicit node domain. See [network setup](docs/network.md). Worker ports remain loopback-only. The public gateway forwards to the application gateway, which preserves the authenticated Go model routes and serves isolated application hosts.

## Use

1. Open AIAS and choose Install or Start. When resources fit, the model starts using automatic defaults and opens its chat, image, or audio workspace. You can prepare input while it loads; sending remains disabled until it is ready. Progress follows runtime preparation, file download, model loading and warmup. The completion banner links directly to the model. If another model must stop first, confirm the listed resource plan. Manual runtime tuning belongs to advanced administration, not the ordinary launch flow.
2. Inspect runtime memory and disk usage in **Status**. Copy the inference API key directly from this page. Select a ready model in **Workspace**. Its capabilities determine whether chat, image, or audio controls appear.
3. Sign in with the development account `user` / `user`. Management requires a browser session. Applications use the single inference key, which cannot install or stop models. In **Models**, copy an endpoint or its ready-to-run curl test command. Audio upload commands require an `audio.wav` file; image commands save JSON to `image-response.json`; audio generation returns an asynchronous job.

```sh
curl https://qwen35.nvidia.aias.zyx.tw/v1/chat/completions \
  -H "Authorization: Bearer $AIAS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen35","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_tokens":512}'
```

`GET /v1/models` lists ready aliases. A model hostname lists only its own model and rejects a mismatched `model` value. `/openapi.json` describes the supported inference API. This is a bounded OpenAI-compatible subset, not every parameter of every upstream engine.

| Endpoint | Behavior |
|---|---|
| `POST /v1/chat/completions` | Text or streaming chat; one uploaded PNG/JPEG for vision recipes |
| `POST /v1/images/generations` | One PNG as `data[0].b64_json`; optional image data URL |
| `POST /v1/audio/generations` | Asynchronous music or sound job |
| `POST /v1/audio/transcriptions` | Multipart file, up to 64 MiB; transcription or standalone `operation=diarization` |
| `GET /v1/jobs/{id}` | Job progress and result |
| `GET /v1/files/{name}` | Authenticated generated output, up to 24 hours and 1 GiB total |

Local MCP remains at `http://127.0.0.1:11400/mcp`. Its v0.2 tools use `recipe_id`: `status`, `hardware`, `model_list`, `model_pull`, `model_up`, `model_down`, `job_status`, `generate_image`, and `generate_audio`. `model_up` accepts `dry_run` and explicit `evict=true`. The public gateway blocks MCP.

The v0.2 Go API replaces the legacy Python tool arguments. URL-based audio download and combined transcript/diarization alignment from v0.1 have not been ported; use the upload workspaces or multipart API for the available audio operations. The [legacy reference](docs/legacy-v0.1.md) describes the previous version.

## Configure

For NVIDIA, set node configuration in `/opt/aias/.env` inside WSL. For Intel, set `{"domain":"intel.aias.zyx.tw"}` in `C:\ProgramData\aias\node.json` and restart the `aias-native` scheduled task while idle. Keep keys and model state in the existing `aias-state` volume.

| Setting | Purpose | Default |
|---|---|---|
| `AIAS_PUBLIC_DOMAIN` | Allowed node hostname and single-label model subdomains | Local access only |
| `AIAS_IMAGE` | Packaged service image, or an immutable `sha-<commit>` tag | `aias-server:0.4.0-dev.2` |
| `AIAS_STATE` | Service state, account hash, session signing secret and inference key | `/state` |
| `AIAS_HARDWARE_FILE` | Windows inventory, refreshed by `aias-hardware` | `/host/hardware.json` |
| `AIAS_AUDIO_WORK` | Shared bounded audio decoding workspace | `/work` |
| `AIAS_OUT` | Generated output | `/out` |
| `AIAS_ADMIN_USERNAME` / `AIAS_ADMIN_PASSWORD` | Initial account, read only when `account.json` does not exist | `user` / `user` |

The scheduler reserves 1,024 MiB for the desktop and 512 MiB as a safety margin. Recipe estimates include runtime memory and bounded context. Disk estimates conservatively include fresh engine downloads, unpacking and weights; shared caches can reduce actual usage. Disk admission uses the smaller of WSL free space and the Windows volume containing its VHDX. Intel Arc shares system RAM, so its admission budget reserves 4 GiB for Windows and counts models once against available RAM. OpenVINO GPU execution is enabled; CPU and NPU inference are not enabled by device detection alone.

## Applications

The Applications category contains reviewed and batch-validated local adaptations of Hugging Face Spaces. A source inspector filters external services and unsupported environments, then a shared Transformers recipe and real inference tests qualify simple single-model applications. MagicPrompt and Anime Remove Background use pinned source and model revisions, frozen dependencies, bounded inputs, and CPU execution on both supported PCs. Hugging Face likes order applications; model download counts remain a separate ranking signal.

Install or Start opens a separate progress tab. Once the service is ready, that tab opens the application's own web interface. Ready cards and completion banners can reopen it. Stop retains the model cache; Remove deletes the app's own cache and temporary outputs after confirmation. Installed applications also appear in Models, with ready models and apps first and controls for start, stop, and open.

Application URLs use `https://app-magicprompt.nvidia.aias.zyx.tw/` or the corresponding Intel node. Management uses the existing store login. An app receives an isolated session through a short-lived, single-use launch ticket; it never receives the store cookie or inference key. Local access uses a separate loopback app port. Model URLs and their OpenAI-compatible interfaces keep their existing names.

Each app uses at most four CPU cores and 4 GiB of memory, in its own unprivileged container and data volume. Both Windows and Docker VM memory budgets are checked, including current model reservations. Applications cannot evict models. The first install loads the bundled immutable image and downloads model weights; cached starts need no dependency installation. Windows Application Control blocked a native Gradio dependency during validation, so applications use the same Linux image on both platforms without altering Windows protection settings.

See [application architecture and validation](apps/README.md) and [source licenses](apps/NOTICE.md). These first packages use HTTP and SSE. The batch workflow admits recognized single-model pipelines after real CPU inference and cached restart. Arbitrary Spaces, cloud-only ZeroGPU dependencies, external API keys, and WebSocket applications require separate support.

## Automatic catalog checks

The first service start begins a metadata scan. Three bounded workers check candidate repositories for the active runtime, pin revisions, and validate the architecture, quantization, weight files, tokenizer, and default chat template. Compatible recipes enter the persistent catalog immediately. The scanner does not download model weights, start a model, or evict an existing deployment.

Catalog checks run in the background. The store exposes install, start, and use actions; it does not expose scanner controls or recipe diagnostics. Endpoint and test-command controls appear only while a model is ready. Models that fit start directly after an internal resource plan. Stopping another model still requires confirming the resource plan. Closing the browser does not stop a server scan. A service restart resumes pending work; completed batches continue from saved discovery cursors on the next daily run. `AIAS_CATALOG_SCAN=off` disables automatic starts while retaining the manual controls. Authenticated `GET`, `POST` and `DELETE /api/v1/hub/scan` read, start/resume, and pause a batch. POST accepts `{"limit":1500}`, with a maximum of 5,000 candidates per run and 20,000 stored results per node.

Compatible revisions remain pinned. Rejections are cached for seven days; temporary failures can be retried after ten minutes when encountered again. Requests respect a separate anonymous API budget and retry temporary errors, including rate limits. Reasons remain visible in full Hub browsing. Embedding/ranking tasks, MLX layouts, missing weight shards, missing chat templates, and custom tokenizer code cannot qualify as chat recipes merely by carrying a `text-generation` tag.

The backend distinguishes artifact compatibility from actual hardware inference validation. Readiness validation concerns download, configuration, startup, API responses, and restart; answer quality is not an installation requirement. Resource capacity is a separate admission decision. Catalog cards load incrementally, and ready models and recipes that fit remain first.

Official publisher feeds receive priority: Qwen, NVIDIA, Meta, Mistral, Google, Microsoft, DeepSeek, Stability AI, OpenAI, and Hugging Face's SmolLM models. Intel checks the OpenVINO publisher. Search metadata can immediately identify a missing license, unsupported architecture or quantization, and NVFP4 requirements. Cards show one short reason before installation. Metadata alone never marks an unchecked model as runnable; incomplete evidence remains unknown and full pinned artifact checks are still required.

Store ordering keeps ready models and hardware availability first, then official publishers and descending Hugging Face download counts within each group. Popularity is stored separately from immutable recipe revisions and refreshes during background discovery and browsing. Older native servers can use an operator-refreshed `catalog-popularity.json` in the web directory without replacing the executable.

An offline scan uses the same Go implementation, without Docker or a running model service:

```sh
AIAS_SCAN_ONLY=1 AIAS_STATE=/path/to/catalog ./aias-server
AIAS_SCAN_ONLY=1 AIAS_SCAN_BACKEND=openvino AIAS_STATE=/path/to/intel-catalog ./aias-server
```

This writes recipes, durable progress, per-repository results, and an operator-facing `catalog-scan-summary.json`. Older Intel control planes can receive a catalog upgrade while awaiting a trusted executable signature. Such a node has the imported results, but cannot run the new in-process scanner until its backend is upgraded. The same install/start interface uses its existing runtime.

## How it works

```mermaid
flowchart LR
    Browser[Next.js store and workspaces] --> Apps[TypeScript application gateway]
    Client[OpenAI-compatible client] --> Gateway[TLS gateway]
    Gateway --> Apps
    Apps --> Go[Go model API and scheduler]
    Apps --> Spaces[CPU Space containers]
    Go --> Hub[Hugging Face recipe downloads]
    Go --> Docker[Docker inside WSL]
    Docker --> LLM[Ollama and vLLM]
    Docker --> Workers[Image and audio workers]
    Go --> Intel[Native OpenVINO workers on Intel Arc]
```

Go owns model authentication, durable aliases, resource reservations, install jobs, MCP, and inference routing. A TypeScript gateway manages applications, checks their resources against the Go model inventory, and routes their isolated web services. Next.js exports static assets served by Go. Python is confined to inference workers and the bounded model download tools supplied by those runtimes.

The inference key and private session signing secret are generated locally. The administrator password is stored as a salted PBKDF2-SHA256 hash with 600,000 iterations. Browser sessions use signed, HttpOnly, host-only cookies. The former management key is no longer accepted for login or as a Bearer credential; a separate private signing secret invalidates the former key-based sessions on upgrade. Uploaded audio is decoded in a separate container with no network, no GPU, a read-only filesystem, dropped capabilities, and bounded memory, output size, and execution time. Arbitrary Hub repository code is never used as deployment configuration.

## Develop

Source editing and git may run locally. On Loki's environment, dependency installation, build, typecheck, tests, and servers run on the PVE sandbox VM; GPU and installer validation run on king or the Intel laptop.

```sh
cd server && go test -race ./... && go vet ./...
cd ../web && npm ci && npm run typecheck && npm test && npm run lint && npm run build
cd .. && docker build -f server/Dockerfile -t aias-server:0.4.0-dev.2 .
```

Cross-compile `launcher/` for Windows with `GOOS=windows GOARCH=amd64`. Package the tested Docker image as `server-image.tar.gz` with `server-image.sha256`, place it and the launcher, scripts, WSL config and worker sources in `installer/payload/`, then run `installer/build.ps1` on Windows with WiX 6.0.2. CI builds and exercises the service image and verifies silent MSI installation and removal without provisioning its runner.

See [validation notes](docs/validation.md) for measured results and remaining checks.

## Limitations

- This is a single-owner development release, not a multi-tenant public inference service.
- Windows Application Control can block the unsigned native executable even after MSI installation succeeds. The tested Intel laptop retains the preceding working control plane with the current catalog and web app. The web app supports older servers through their read-only admission-plan API; reliable executable upgrades on controlled Windows systems require trusted code signing.
- The Ollama recipe uses an upstream mutable model tag; its resolved weight digest is not yet recorded. Hugging Face recipe revisions are pinned.
- Shared NVIDIA recipes cover safetensors Qwen2/Qwen3, Llama, Mistral, Gemma/Gemma2, Phi3, and Whisper architectures without custom repository code. Intel recipes use complete preconverted chat models from the OpenVINO publisher. NVIDIA also accepts AWQ GEMM and GPTQ 4-bit safetensors (group size 32/64/128), using packed file sizes for memory estimates. Image recipes accept complete Stable Diffusion / SDXL Diffusers pipelines with standard packaged components and FP16 safetensors, using CPU offload and a 512 px size limit. GGUF, FP8, adapters, gated models, and unknown architectures still require separate runtime support. Resource estimates are conservative, and shared family recipes remain experimental until each model is exercised.
- Deployment intent persists. Jobs and chat history do not survive a service restart; surviving workers are stopped and desired models are readmitted on startup.
- Cancelling generation retains its resource lease until bounded worker execution finishes. Chat's stop control stops display while the server drains the response.
- New Windows provisioning with an actual reboot requires a separate fresh-machine validation. AudioCraft's pinned runtime does not support RTX 50-series GPUs. Model licenses are independent of this application's MIT license.

## Contributing

Issues and PRs welcome. Start with [CONTRIBUTING.md](https://github.com/zyx1121/.github/blob/main/CONTRIBUTING.md).

## License

[MIT](LICENSE). Model licenses remain with their respective authors.
