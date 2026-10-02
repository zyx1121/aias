```
 █████╗ ██╗ █████╗ ███████╗
██╔══██╗██║██╔══██╗██╔════╝
███████║██║███████║███████╗
██╔══██║██║██╔══██║╚════██║
██║  ██║██║██║  ██║███████║
╚═╝  ╚═╝╚═╝╚═╝  ╚═╝╚══════╝
```

# aias

> A Windows AI model store: choose a model, run it locally, and use it from a workspace or API.

`windows` · `go` · `next.js` · `docker` · `hugging-face`

[![CI](https://github.com/zyx1121/aias/actions/workflows/ci.yml/badge.svg)](https://github.com/zyx1121/aias/actions) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](#license)

AIAS turns an NVIDIA Windows PC into a local model host. Browse reviewed Hugging Face recipes, inspect the resource plan, and open a chat, image, or audio workspace after the model is ready. The same models are available through authenticated HTTP endpoints.

```json
GET /health
{"backend":"go","ok":true,"version":"0.2.0-dev.1"}
```

## What it does

- **Install a Windows host** with an MSI, resumable WSL provisioning, Docker, and NVIDIA container support. Model runtimes download on demand.
- **Inspect hardware** including Windows CPU, GPU, NPU candidates, memory, disks, and the memory and disk limits actually available to WSL.
- **Browse Hugging Face** by chat, image, or audio category, with search and continuous loading, and install supported recipes. A Hub search result without a recipe is discoverable but cannot be executed.
- **Share resources** between multiple models. Admission checks GPU, RAM, disk, pending starts and downloads; models serving requests are protected from eviction. Idle models are stopped only after explicit approval of a resource plan.
- **Use models** through streaming chat, text/image generation, music/sound generation, transcription, standalone diarization, HTTP APIs, and local MCP management.

## Deploy

Download `aias-0.2.0-dev.1-x64.msi` from [GitHub Releases](https://github.com/zyx1121/aias/releases/tag/v0.2.0-dev.1). This development build is unsigned. It targets an administrator account on Windows 11 x64 with an NVIDIA GPU, a current Windows driver, WSL 2, and sufficient disk space for the selected recipes.

Run the MSI. Its launcher requests elevation and inspects hardware, provisions the dedicated `aias` WSL distro, and starts the Go service and static Next.js app. If WSL needs a restart, setup registers a continuation task for the installing user. Open **AIAS** from the Start menu to continue setup or open the local login page.

The MSI contains the prebuilt service image; it does not compile Go or Next.js on the target PC. Docker engine images and model weights are installed only when a recipe is selected. The local URL is `http://127.0.0.1:11400`.

For unattended installation, install the files and then provision under the Windows account that owns the WSL distro:

```powershell
msiexec /i aias-0.2.0-dev.1-x64.msi /qn /norestart
& "$env:ProgramFiles\AIAS Store\scripts\install.ps1"
```

Do not run WSL provisioning as `SYSTEM`; WSL distributions belong to a Windows user. Removing the MSI retains the WSL data. To remove the runtime and all models deliberately, run `scripts/uninstall.ps1` as the owning administrator before removing the MSI. The legacy v0.1 uninstaller also deletes the shared distro and must not be used as an upgrade step.

Public access requires a TLS gateway and an explicit node domain. See [network setup](docs/network.md). Model containers publish no ports; the gateway forwards to the authenticated Go service.

## Use

1. Open AIAS, choose a supported recipe, and inspect its resource plan. Confirm the listed evictions only when you want those models stopped.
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

Set node configuration in `/opt/aias/.env` inside WSL. Keep keys and model state in the existing `aias-state` volume.

| Setting | Purpose | Default |
|---|---|---|
| `AIAS_PUBLIC_DOMAIN` | Allowed node hostname and single-label model subdomains | Local access only |
| `AIAS_IMAGE` | Packaged service image, or an immutable `sha-<commit>` tag | `aias-server:0.2.0-dev.1` |
| `AIAS_STATE` | Service state, account hash, session signing secret and inference key | `/state` |
| `AIAS_HARDWARE_FILE` | Windows inventory, refreshed by `aias-hardware` | `/host/hardware.json` |
| `AIAS_AUDIO_WORK` | Shared bounded audio decoding workspace | `/work` |
| `AIAS_OUT` | Generated output | `/out` |
| `AIAS_ADMIN_USERNAME` / `AIAS_ADMIN_PASSWORD` | Initial account, read only when `account.json` does not exist | `user` / `user` |

The scheduler reserves 1,024 MiB for the desktop and 512 MiB as a safety margin. Recipe estimates include runtime memory and bounded context. Disk estimates conservatively include fresh engine downloads, unpacking and weights; shared caches can reduce actual usage. Disk admission uses the smaller of WSL free space and the Windows volume containing its VHDX. Intel, NPU, and CPU backends are reported as unavailable until implemented and validated.

## How it works

```mermaid
flowchart LR
    Browser[Next.js store and workspaces] --> Go[Go API and scheduler]
    Client[OpenAI-compatible client] --> Gateway[TLS gateway]
    Gateway --> Go
    Go --> Hub[Hugging Face recipe downloads]
    Go --> Docker[Docker inside WSL]
    Docker --> LLM[Ollama and vLLM]
    Docker --> Workers[Image and audio workers]
```

Go owns authentication, durable aliases, resource reservations, install jobs, MCP, and inference routing. Next.js exports static assets served by Go. Python is confined to inference workers and the bounded model download tools supplied by those runtimes.

The inference key and private session signing secret are generated locally. The administrator password is stored as a salted PBKDF2-SHA256 hash with 600,000 iterations. Browser sessions use signed, HttpOnly, host-only cookies. The former management key is no longer accepted for login or as a Bearer credential; a separate private signing secret invalidates the former key-based sessions on upgrade. Uploaded audio is decoded in a separate container with no network, no GPU, a read-only filesystem, dropped capabilities, and bounded memory, output size, and execution time. Arbitrary Hub repository code is never used as deployment configuration.

## Develop

Source editing and git may run locally. On Loki's environment, dependency installation, build, typecheck, tests, and servers run on the PVE sandbox VM; GPU and installer validation run on king.

```sh
cd server && go test -race ./... && go vet ./...
cd ../web && npm ci && npm run typecheck && npm test && npm run lint && npm run build
cd .. && docker build -f server/Dockerfile -t aias-server:0.2.0-dev.1 .
```

Cross-compile `launcher/` for Windows with `GOOS=windows GOARCH=amd64`. Package the tested Docker image as `server-image.tar.gz` with `server-image.sha256`, place it and the launcher, scripts, WSL config and worker sources in `installer/payload/`, then run `installer/build.ps1` on Windows with WiX 6.0.2. CI builds and exercises the service image and verifies silent MSI installation and removal without provisioning its runner.

See [validation notes](docs/validation.md) for measured results and remaining checks.

## Limitations

- This is a single-owner development release, not a multi-tenant public inference service.
- The Ollama recipe uses an upstream mutable model tag; its resolved weight digest is not yet recorded. Hugging Face recipe revisions are pinned.
- Only reviewed recipes and one NVIDIA GPU are admitted. Hardware inventory does not imply an Intel or NPU runtime is available.
- Deployment intent persists. Jobs and chat history do not survive a service restart; surviving workers are stopped and desired models are readmitted on startup.
- Cancelling generation retains its resource lease until bounded worker execution finishes. Chat's stop control stops display while the server drains the response.
- New Windows provisioning with an actual reboot requires a separate fresh-machine validation. AudioCraft's pinned runtime does not support RTX 50-series GPUs. Model licenses are independent of this application's MIT license.

## Contributing

Issues and PRs welcome. Start with [CONTRIBUTING.md](https://github.com/zyx1121/.github/blob/main/CONTRIBUTING.md).

## License

[MIT](LICENSE). Model licenses remain with their respective authors.
