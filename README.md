<div align="center">

<h1>aias</h1>

<p><strong>A Windows AI app and model store: run models and curated Hugging Face Spaces locally, and drive them over MCP.</strong></p>

[![Go](https://img.shields.io/badge/Go-1.26-00ADD8?style=flat-square&logo=go&logoColor=white)](server)
[![Windows](https://img.shields.io/badge/Windows-11%20x64-0078D4?style=flat-square&logo=windows&logoColor=white)](installer)
[![Release](https://img.shields.io/badge/release-0.4.0--dev.3-6B7280?style=flat-square)](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.3)
[![Private](https://img.shields.io/badge/repo-private-6B7280?style=flat-square)](#limits)

**English** | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md)

</div>

```json
GET /health
{"backend":"go","ok":true,"version":"0.4.0-dev.3"}
```

AIAS turns an NVIDIA or Intel Windows PC into a local model host. You browse Hugging Face models, check the resource plan, and open a chat, image or audio workspace when the model is ready. The same models answer on authenticated HTTP endpoints and over MCP. Curated Spaces install as separate local applications with their own web interfaces.

## Features

- **One MSI**: NVIDIA uses resumable WSL provisioning, Docker and CUDA containers. Intel uses a bundled OpenVINO runtime with direct Arc GPU access. Model runtimes download on demand.
- **Hardware view**: CPU, GPU, NPU candidates, memory, disks, and the limits of the selected runtime.
- **Model store**: chat, image and audio models from Hugging Face, with pinned revisions. A background scanner checks new candidates, and models that fit the hardware come first.
- **Applications**: reviewed, pinned Space adaptations (MagicPrompt, Anime Remove Background), each in its own container, on the NVIDIA GPU when there is room and on CPU otherwise.
- **Shared resources**: admission checks GPU, RAM, disk and pending work. Busy models are never evicted, and idle models stop only after you approve a plan.

## Quick start

Download `aias-0.4.0-dev.3-x64.msi` from [Releases](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.3) and run it as an administrator on Windows 11 x64 with a supported NVIDIA or Intel GPU. Open **AIAS** from the Start menu. The store opens at `http://127.0.0.1:11402`. Sign in with the development account `user` / `user`.

[docs/install.md](docs/install.md) covers unattended installs, WSL, upgrades, removal and node settings.

## Usage

1. Open AIAS and choose Install or Start. The model opens its workspace when it is ready.
2. In **Status**, copy the inference API key. In **Models**, copy an endpoint or its curl test.
3. Call the OpenAI-compatible API:

```sh
curl https://qwen35.nvidia.aias.zyx.tw/v1/chat/completions \
  -H "Authorization: Bearer $AIAS_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen35","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_tokens":512}'
```

Local MCP is at `http://127.0.0.1:11400/mcp`, with the tools `status`, `hardware`, `model_list`, `model_pull`, `model_up`, `model_down`, `job_status`, `generate_image` and `generate_audio`. The public gateway blocks MCP. [docs/usage.md](docs/usage.md) lists each endpoint.

## Configuration

| Setting | For | Default |
|---------|-----|---------|
| `AIAS_PUBLIC_DOMAIN` | the node hostname and its model subdomains | local access only |
| `AIAS_IMAGE` | the service image, or an immutable `sha-<commit>` tag | `aias-server:0.4.0-dev.3` |
| `AIAS_ADMIN_USERNAME`, `AIAS_ADMIN_PASSWORD` | the first account | `user` / `user` |
| `AIAS_CATALOG_SCAN` | `off` stops automatic catalog scans | on |

NVIDIA reads `/opt/aias/.env` inside WSL. Intel reads `C:\ProgramData\aias\node.json`. [docs/install.md](docs/install.md) has the full table, and [docs/network.md](docs/network.md) the public gateway.

## How it works

```mermaid
flowchart LR
    Browser[Next.js store and workspaces] --> Apps[TypeScript application gateway]
    Client[OpenAI-compatible client] --> Gateway[TLS gateway]
    Gateway --> Apps
    Apps --> Go[Go model API and scheduler]
    Apps --> Spaces[Space containers]
    Go --> Hub[Hugging Face recipe downloads]
    Go --> Docker[Docker inside WSL]
    Docker --> LLM[Ollama and vLLM]
    Docker --> Workers[Image and audio workers]
    Go --> Intel[Native OpenVINO workers on Intel Arc]
```

- Go owns model authentication, durable aliases, resource reservations, install jobs, MCP and inference routing. Next.js exports static assets that Go serves.
- A TypeScript gateway manages applications, checks their resources against the Go model inventory and routes their isolated web services.
- Python runs only in inference workers and the download tools of those runtimes.
- AIAS makes the inference key and the session signing secret locally. The admin password is a salted PBKDF2-SHA256 hash with 600,000 iterations.
- Uploaded audio goes to a separate decoder container with no network, no GPU, a read-only filesystem and bounded memory and time. AIAS never uses code from a Hub repository as deployment configuration.

More detail: [architecture and full limits](docs/architecture.md), [applications](docs/applications.md), [catalog checks](docs/catalog.md), [validation](docs/validation.md), [legacy v0.1](docs/legacy-v0.1.md).

## Limits

- A single-owner development release, not a multi-tenant public inference service.
- The MSI is not signed. Windows Application Control can block the native executable after a good install.
- Shared recipes cover common safetensors architectures (Qwen, Llama, Mistral, Gemma, Phi3, Whisper, Stable Diffusion). GGUF, FP8, adapters, gated models and unknown architectures need separate support.
- Jobs and chat history do not survive a service restart. Deployment intent does.
- A fresh Windows install with a real reboot still needs its own validation. AudioCraft does not support RTX 50-series GPUs.

## For AI agents

Facts for coding agents and LLM tools. The rules for changing the code are in [AGENTS.md](AGENTS.md).

- **Summary**: Windows MSI that turns an NVIDIA or Intel PC into a local model host. Go scheduler and API, Next.js store, Docker in WSL or native OpenVINO workers, curated Hugging Face recipes and Spaces.
- **Type**: app
- **Interfaces**: store at `http://127.0.0.1:11402`, Go API on `:11400`, OpenAI-compatible `/v1/*` with a Bearer key, MCP at `http://127.0.0.1:11400/mcp`, `/openapi.json`
- **Install**: the MSI from https://github.com/zyx1121/aias/releases, or `msiexec /i aias-0.4.0-dev.3-x64.msi /qn /norestart` then `scripts/install.ps1`
- **Run**: open AIAS from the Start menu
- **Verify**: `GET /health` returns `{"backend":"go","ok":true}`. Dev: `cd server && go test -race ./... && go vet ./...`
- **Config**: `/opt/aias/.env` in WSL (NVIDIA), `C:\ProgramData\aias\node.json` (Intel)
- **Secrets**: the inference key, the session signing secret and the account hash, all generated in `AIAS_STATE`
- **Limits**: single owner. The MSI has no code signature, and Windows Application Control can block it.

## Development

```sh
cd server && go test -race ./... && go vet ./...
cd ../web && npm ci && npm run typecheck && npm test && npm run lint && npm run build
cd .. && docker build -f server/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t "aias-server:sha-$(git rev-parse HEAD)" .
```

Build a deployed image from a clean checkout and always pass `REVISION`: without it `/health` reports `revision: development`.

Cross-compile `launcher/` with `GOOS=windows GOARCH=amd64`. Put the tested image (`server-image.tar.gz`, `server-image.sha256`), the launcher, scripts, WSL config and worker sources in `installer/payload/`. Then run `installer/build.ps1` on Windows with WiX 6.0.2. [PLAN.md](PLAN.md) holds the release scope.

## License

[MIT](LICENSE). Model licenses stay with their authors.
