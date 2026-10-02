# Development validation

This document records development validation on king (RTX 3080) and laptop (Intel Arc 130T). Each section names the version and hardware exercised. It does not claim validation on other hardware or fresh-machine flows.

## Automated checks

Sandbox runs Go race tests and vet, Next.js TypeScript, ESLint and production export, and a complete Go/Next.js container build. Tests cover concurrent admission, pending download disk reservations, RAM limits, active-request protection, legacy pin removal and explicit eviction consent, failed stop accounting, restart survivors, durable deployment state, password authentication and persistence, login rate limits, retired management-key rejection, hostname isolation, bounded inputs and streaming request leases. Web tests parse the generated curl arguments for chat, image, audio generation and uploads, and check PowerShell JSON quoting.

GitHub Actions repeats these checks, runs the 47 legacy Python tests, exercises the real service image, and builds a genuine WiX MSI. Windows CI verifies silent installation and removal without provisioning its runner. The packaged image has an immutable commit tag, and `/health` reports its source revision.

## Windows and networking

The MSI was installed on king with exit code 0. Running its installed provisioning script upgraded the existing WSL instance and preserved model caches. Inventory reports Ryzen 9 9900X, 12 cores/24 threads, RTX 3080 with 10,240 MiB, AMD integrated graphics, about 61.7 GiB RAM, and no NPU candidates. Disk admission uses physical C: free space, not the larger WSL virtual filesystem capacity.

The node and wildcard model domains use trusted HTTPS through the gateway. Public unauthenticated administration returns 401; public MCP returns 404. The actual Qwen3 and Qwen3.5 model subdomains return only their own model and complete chat requests. A generated image was uploaded to the public Qwen3.5 vision endpoint, which correctly described its teapot.

## GPU and browser evidence

- Qwen3 0.6B on vLLM and Qwen3.5 4B on Ollama run together. Safari completes a streamed Traditional Chinese conversation. Ollama uses a 4,096-token context and the UI supports its reasoning stream.
- Qwen3.5 0.8B on vLLM answered a simple arithmetic question correctly and described the public test image as a white porcelain tea set on a wooden table. Its vision preprocessing is capped at 262,144 pixels to bound the encoder allocation. The small model is experimental and does not consistently follow exact-output instructions.
- SD Turbo generated a 512 x 512 PNG with four steps and seed 42 in 2.13 seconds, with a PyTorch peak of 3,097 MiB. The PNG was retrieved and visually inspected. Safari then uploaded it as a reference, generated a new 512 x 512 variation, and displayed the result with a working authenticated download link.
- An unapproved MusicGen start was refused with a plan to stop Qwen3.5. Explicit eviction stopped that model and preserved Qwen3. During a five-second MusicGen generation, Qwen3 answered another request and attempting to stop MusicGen returned 409. Safari displayed the result and played the five-second WAV.
- AudioGen produced five seconds of 16 kHz mono WAV in 13.91 seconds, with a PyTorch peak of 5,331 MiB and a measured 328 MiB burst.
- Whisper starts with an explicit 2,048-token audio batch budget. A Safari upload in the 320 px workspace correctly transcribed the public JFK fixture: "And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country." Whisper and Nemotron were running together.
- Nemotron processed the public Whisper JFK fixture through the isolated upload decoder: 11 seconds of audio, one speaker, three RTTM intervals, 2.51 seconds of inference. A preceding attempt with insufficient burst capacity was correctly refused.
- Safari verified Hugging Face search with supported and unsupported results, the hardware dialog, light and dark themes, and a 320 px responsive viewport without horizontal overflow. The hardware dialog fits within 288 px.

## Store browsing and status follow-up

The updated Go Hub adapter preserves search and category filters across cursor pages. Regression tests cover opaque cursor encoding, last-page termination, rejected inputs, rate limits, malformed responses, foreign continuation URLs, and reviewed-recipe mapping. Hardware tests verify that Windows disk totals and free space remain distinct from the WSL filesystem and the scheduler's conservative free-space limit.

Safari loaded 24, 48, and 72 unique Hub results by scrolling, and image and audio categories filtered both installable recipes and live Hub results. The status tab shows accessible usage rings with used and total capacity, while each navigation item changes the page heading and description. The new app mark and navigation use shared tooltip bubbles. The footer corners and repetitive machine-specific copy were removed. The store and status layouts fit Safari's 320 px responsive viewport, in light and dark themes.

## Not yet validated

A clean Windows machine without WSL, actual reboot continuation, NPU/CPU inference, and RTX 50-series AudioCraft remain unvalidated. The development MSI is unsigned. Successful upgrades are not evidence of a fresh-machine reboot test. A verified recipe means its pinned model passed the checks on the GPU named below; it is not a compatibility guarantee for every GPU or an evaluation of general answer quality.


## 0.3.0 development validation

Intel laptop: ASUS Vivobook 14, Core Ultra 5 225H, Intel Arc 130T driver 32.0.101.8132, 32 GiB RAM. OpenVINO 2026.2 detected CPU, GPU, and NPU. GPU inference was exercised with pinned OpenVINO Qwen3 0.6B INT4 and Qwen2.5 1.5B INT4. Both models stayed loaded and returned streamed responses through the Go API. NPU detection is inventory only; NPU inference is not enabled.

The shared resolver verifies immutable HF revisions, safe architecture families, safetensors or complete OpenVINO IR, and conservative resource estimates. Tests cover rejected gated/remote-code/quantized/oversized formats, persistent aliases, revision pinning, and shared-memory admission with busy-model protection. Windows builds use a native resource adapter and job objects that terminate owned workers with the control plane.

The MSI bundles both backend executables and native Python inference dependencies. CI checks the actual installed Windows control plane, login, static UI, and RAM/disk inventory without claiming GPU execution on the hosted runner. Fresh NVIDIA WSL reboot-continuation remains a separate validation requirement.


## 0.3.0-dev.2 catalog coverage

The bundled catalog expands from 8 to 28 NVIDIA recipes and from 3 to 18 Intel recipes. Revisions come from live Hugging Face metadata and are immutable. The same shared resolver remains available for additional compatible repositories. The store puts ready models first, then models that fit available resources, then models that require freeing memory, and finally models exceeding memory or disk capacity. Within each group, verified recipes precede experimental ones.

The resource snapshot is read-only. Unit tests cover RAM, shared Intel memory counted once, pending starts and downloads, GPU capacity, disk constraints, and preservation of deployment state. Catalog reload tests retain verification only when the saved revision matches the tested revision. Web tests cover ordering across loaded Hub pages without dropping or duplicating results. Go race tests and vet, TypeScript, web tests, lint, and production export pass on sandbox.

### RTX 3080, vLLM

Eleven additional recipes were installed, started, called through the authenticated Go API, and stopped. The original Qwen3 and Qwen3.5 deployments were restored afterward. Chat checks exercise nonstream arithmetic, SSE completion, and multiturn recall. Speech checks transcribe the real JFK audio fixture twice with an explicit English language parameter.

| Models | Result |
|---|---|
| SmolLM2 135M, 360M, 1.7B Instruct | Nonstream, streaming, and recall checks passed |
| Qwen2.5 Coder 0.5B and 1.5B Instruct | Nonstream, streaming, and recall checks passed |
| Qwen2.5 1.5B Instruct and Qwen3 1.7B | Nonstream, streaming, and recall checks passed |
| Whisper base and small | Both repetitions returned the expected speech text |
| TinyLlama 1.1B Chat | Runtime and streaming passed, but recall and exact-output quality were inconsistent; remains experimental |
| DeepSeek R1 Distill Qwen 1.5B | Nonstream, streaming, and recall passed with a 1,024-token output budget; reasoning and final answers were checked separately |

The ten recipes with successful functional and basic answer checks are marked verified at their tested revisions. Larger Qwen variants remain available with conservative resource estimates and an experimental label. For example, the full-precision Qwen3 4B and 8B recipes exceed the RTX 3080 budget and are shown below models that fit.


### Intel Arc 130T, OpenVINO 2026.2

Eight additional recipes were installed and exercised with nonstream arithmetic, SSE completion, multiturn recall, and simultaneous requests to the new model and the existing Qwen2.5 model. The original three models remained loaded throughout. A test-harness variable-shadowing error interrupted concurrency checks during the initial run; the corrected suite was rerun for all eight models and completed without transport or runtime errors.

| Models | Result |
|---|---|
| Qwen2.5 Coder 0.5B, 1.5B, and 3B INT4 | Chat, recall, and simultaneous requests passed |
| Qwen3 1.7B INT8 and Qwen2.5 1.5B Instruct INT8 | Chat, recall, and simultaneous requests passed |
| DeepSeek R1 Distill Qwen 1.5B INT4 | Chat, recall, and simultaneous requests passed; final answers checked after reasoning with a 1,024-token output budget |
| Qwen2 0.5B INT4 | Runtime passed; misspelled the remembered word and changed the requested phrase; remains experimental |
| TinyLlama 1.1B Chat INT4 | Runtime and recall passed; arithmetic output repeated until its token limit; remains experimental |

Six Intel recipes and ten NVIDIA recipes are marked verified. The nineteen newly exercised recipes all completed inference, but the three with observed answer-quality issues remain experimental. These small checks establish basic functionality, not a benchmark score or a general accuracy guarantee.

The same existing app mark is supplied as SVG, PNG, ICO, and Apple icon assets. Browser metadata uses only `AI App Store`. Container and Windows installer smoke checks assert the new page title. The Windows package version is `0.3.2`, corresponding to release `0.3.0-dev.2`.

### Controlled Windows upgrade

The `0.3.2` MSI installed on both hosts with exit code 0. On the Intel laptop, Windows Application Control then blocked the new unsigned control-plane executable (Code Integrity event 3077). The previously working official `0.3.0-dev.1` executable was restored without changing Windows protection settings. The laptop retains that backend while receiving the expanded pinned catalog and current static web app. GPU runtimes, model data, and credentials are preserved.

The web app supports this mixed-version deployment. When an older server omits the catalog availability map, the browser requests its existing read-only admission plans with at most four concurrent requests. It uses those plans for resource ordering and still requires the normal installation or eviction confirmation for mutations. Tests cover ready models, fits, memory and disk limits, unavailable plans, and request concurrency. Windows CI validates packaging, but does not reproduce every enterprise or Smart App Control policy. A trusted code-signing solution is still needed for reliable new executable delivery on such systems.
