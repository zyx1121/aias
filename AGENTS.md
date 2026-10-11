# aias

Windows AI app and model store. Go (`server/`) owns the control plane, scheduler, HTTP and MCP APIs. Next.js (`web/`) owns the UI. Python is only in the model runtime workers. Read [README.md](README.md), [PLAN.md](PLAN.md) and [docs/validation.md](docs/validation.md) first.

## Rules

- Never run repository code from an arbitrary Hugging Face result. One-click installs use curated or scanner-qualified recipes with pinned revisions.
- Keep the existing decoder fixes. Uploaded audio decodes in its own container with no network, no GPU and a read-only filesystem.
- The inference key cannot install or stop models. Management needs a browser session.
- Do not run WSL provisioning as `SYSTEM`. WSL distros belong to a Windows user.
- Auth, keys, sessions, the installer and removal paths are high-risk. A change there needs a reviewer.
- Repository documents and code comments are English.

## Verify

```sh
cd server && go test -race ./... && go vet ./...
cd ../web && npm ci && npm run typecheck && npm test && npm run lint && npm run build
```

Edit and use git on the Mac. Install, build and test on the sandbox. GPU inference and Windows installer tests run on furnace (NVIDIA, `ssh furnace`, then `wsl -d aias`) or the Intel laptop. Do not restart shared WSL or other hosts. An MSI that you did not check on a real host must not replace a working install.
