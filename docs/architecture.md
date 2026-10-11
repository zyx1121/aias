# Architecture and limitations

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

## Limitations

- This is a single-owner development release, not a multi-tenant public inference service.
- Windows Application Control can block the unsigned native executable even after MSI installation succeeds. The tested Intel laptop retains the preceding working control plane with the current catalog and web app. The web app supports older servers through their read-only admission-plan API; reliable executable upgrades on controlled Windows systems require trusted code signing.
- The Ollama recipe uses an upstream mutable model tag; its resolved weight digest is not yet recorded. Hugging Face recipe revisions are pinned.
- Shared NVIDIA recipes cover safetensors Qwen2/Qwen3, Llama, Mistral, Gemma/Gemma2, Phi3, and Whisper architectures without custom repository code. Intel recipes use complete preconverted chat models from the OpenVINO publisher. NVIDIA also accepts AWQ GEMM and GPTQ 4-bit safetensors (group size 32/64/128), using packed file sizes for memory estimates. Image recipes accept complete Stable Diffusion / SDXL Diffusers pipelines with standard packaged components and FP16 safetensors, using CPU offload and a 512 px size limit. GGUF, FP8, adapters, gated models, and unknown architectures still require separate runtime support. Resource estimates are conservative, and shared family recipes remain experimental until each model is exercised.
- Deployment intent persists. Jobs and chat history do not survive a service restart; surviving workers are stopped and desired models are readmitted on startup.
- Cancelling generation retains its resource lease until bounded worker execution finishes. Chat's stop control stops display while the server drains the response.
- New Windows provisioning with an actual reboot requires a separate fresh-machine validation. AudioCraft's pinned runtime does not support RTX 50-series GPUs. Model licenses are independent of this application's MIT license.
