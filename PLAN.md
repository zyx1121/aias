# AIAS development release

Build on the existing Windows model host without losing the deployed decoder fixes.

## Scope

1. Hardware inventory, a curated capability and deployment recipe catalog, Hugging Face discovery, install and start plans, and authenticated HTTP APIs and MCP sharing one Go scheduler.
2. Next.js with the task-web shell and ui.zyx.tw, including the store, installed models, hardware, and chat, image, and audio workspaces.
3. A Diffusers image worker, request leases, bounded generation, streaming chat, durable deployment aliases, and model endpoints.
4. A real MSI, hardware inspection, resumable WSL provisioning, on-demand engines, and upgrade and removal paths.
5. Deploy to king, configure nvidia.aias.zyx.tw and model aliases through the existing gateway, run real GPU and Safari checks, then complete the PR and CI workflow.

## Stack

Go owns the control plane, scheduler, HTTP and MCP APIs. Next.js and TypeScript own the UI. Python is limited to the model runtime workers.

## Execution

- Edit and use git on the Mac. Install dependencies, build and test in sandbox at ~/work/aias-store-20261002.
- GPU inference and Windows installer validation run on king. Do not restart shared WSL or other hosts.
- Keep the shared iCloud checkout unchanged. Its decoder work is preserved in this branch.
- Backend support in this release is NVIDIA. Inventory reports other hardware; unsupported backends remain explicit.
- Gate one-click installs on curated recipes. Never execute repository code from arbitrary Hugging Face results.

## Progress

- [x] Inspect existing code, hardware, shared changes, and design contract.
- [x] Implement and test API, recipes, resource handling, and image worker.
- [x] Implement and build Next.js workspaces.
- [x] Package and validate MSI on the existing king host.
- [x] Deploy and verify public UI and model endpoints on king.
- [x] Review the implementation and prepare the versioned release pipeline.

Release artifacts are built from the merged commit by GitHub Actions. See [releases](https://github.com/zyx1121/aias/releases) for published packages and [validation](docs/validation.md) for the measured coverage.
