# Development validation

This document records evidence for `0.2.0-dev.1`. It does not claim validation on hardware or fresh-machine flows that were not exercised.

## Completed

- Sandbox: Go compilation, `go test -race ./...`, and `go vet ./...`. Tests cover admission races, pending download disk reservations, RAM limits, busy/pinned protection, uncertain stop accounting, durable deployment state, authentication, model hostname isolation, and streaming request leases.
- Sandbox: Next.js TypeScript, ESLint and production export. The complete Go/Next.js Docker image builds and serves real HTML and API responses.
- Safari: login and the real store at a 1280 CSS-pixel viewport, no horizontal overflow; computed typography is 14, 16 and 24 px. Public TLS serves the node.
- King: WiX 6.0.2 produced a genuine MSI. Silent MSI installation returned 0 and installed the launcher. Running its installed provisioning script upgraded the existing WSL instance, preserved caches and produced a healthy Go service.
- King inventory: Ryzen 9 9900X, 12 cores/24 threads; RTX 3080 10,240 MiB plus AMD integrated graphics; about 61.7 GiB RAM; no NPU candidates. Disk admission uses the physical C: free space, not the larger WSL virtual filesystem capacity.
- King: SD Turbo download, start, 512 x 512 image generation, output retrieval and stop. Four steps, seed 42: 2.13 seconds; PyTorch peak 3,097 MiB. The returned PNG was visually inspected.
- King: Qwen3 0.6B on vLLM downloaded, started and answered a real chat request. The vLLM download entrypoint was corrected to `python3` based on the actual image.
- Public networking: DNS-only node and wildcard records, trusted HTTPS, private gateway-to-king routing, unauthenticated admin API returning 401, and public MCP returning 404.

## Remaining before final handoff

- Qwen3.5 text/vision and public model endpoint calls.
- Real concurrent inference and resource refusal/eviction checks.
- Image-to-image and audio generation/transcription/diarization.
- Safari workspaces, mobile viewport and light theme.
- CI, final artifact refresh, deployed revision check and merge.

## Not yet validated

A clean Windows machine without WSL, actual reboot continuation, Intel/NPU/CPU execution, and RTX 50-series AudioCraft. The development MSI is unsigned. The installer has a resumable provisioning implementation, but successful upgrade on king is not evidence of a fresh-machine reboot test.
