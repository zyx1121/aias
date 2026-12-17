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

## 0.3.0-dev.3 shared formats and image families

The resolver now accepts AWQ GEMM and GPTQ 4-bit safetensors (group size 32, 64 or 128) for its supported chat architectures. It reserves memory from packed file bytes rather than treating the packed safetensors parameter count as full-precision weights. Other quantization methods and incompatible checkpoint layouts are still rejected with a specific reason.

Image resolution reads the immutable `model_index.json`, checks standard packaged components, and requires complete FP16 Diffusers model, tokenizer, and scheduler files. Stable Diffusion and SDXL use the shared image worker with CPU offload. Downloads exclude root-level single-file checkpoints and full-precision duplicates. Generation stays bounded to one image, at most 512 px per dimension and 50 steps. Defaults are four steps with zero guidance for the two official Turbo models, and 25 steps with guidance 7.5 for other pipelines. Workspace and copied curl commands use the model's defaults.

### RTX 3080 measurements

- Qwen2.5 1.5B Instruct AWQ (`3ecffa0ceb27851800f45519bab9c457a04405e1`) and GPTQ Int4 (`4f5a0e31008e2966e8f787964bcc4e1105e03dc3`) both downloaded, started, and answered `7 + 8` correctly through nonstream and SSE APIs. Both models then completed simultaneous SSE requests. A second start from the retained cache repeated arithmetic and SSE checks, added multiturn recall of the code word `apricot`, and repeated simultaneous requests. All checks passed. Reservations are 3,896 and 3,364 MiB, respectively, versus 5,582 MiB for the existing full-precision recipe.
- DreamShaper 8 (`a7e52b98680b1ba8ff7bce97c7f9f2e2e5337917`) completed text-to-image, image-to-image, then text-to-image again. All outputs were valid 512 x 512 PNGs. Measured PyTorch peaks were 2,560 / 2,725 / 2,560 MiB; request durations were 7.37 / 3.53 / 4.46 seconds.
- SDXL Turbo (`71153311d3dbb46851df1931d3ca6e939de83304`) passed the same three-request sequence. Peaks were 5,088 / 5,332 / 5,088 MiB; durations were 9.40 / 3.33 / 2.73 seconds. Its conservative reservation is 7,413 MiB GPU memory and 15,282 MiB RAM, including CPU offload.
- The original SD Turbo also passed the three-request sequence after the worker change, with peaks of 1,832 / 1,999 / 1,832 MiB. Generated DreamShaper and SDXL images were visually inspected and depicted the requested ceramic teapot.

The four new pinned entries are included in the bundled catalog, bringing NVIDIA to 32 recipes. Intel remains at 18. Shared family matches remain experimental until their particular revision has been exercised. Image workers still share one image slot; switching models follows the existing explicit eviction plan.

### Browsing and compatibility checks

The default Hub view filters for shared-recipe candidates for the active runtime. The complete Hub view retains all tasks. The browser distinguishes unchecked candidates, missing shared recipes, OpenVINO format requirements, gated access, and resource admission. Failed checks stay on the relevant card and can be retried; a successful resolution immediately exposes its installation plan. Filtering preserves opaque cursors and stops automatic paging after three consecutive pages without candidates, leaving manual continuation available.

Intel's older working backend receives the static UI update. Its candidate search uses an OpenVINO publisher query and filters the results locally, preserving compatibility with the existing API. This does not add CUDA image or quantization support to Intel or bypass Windows Application Control.

Tests use pinned real Hub metadata for both quantization formats and image families. They cover packed-byte accounting, invalid quantization layouts, missing image components, custom pipeline rejection, Intel backend isolation, immutable model-index resolution, recipe persistence, generation limits, candidate filtering, and full-browsing pagination. Go race/vet and Next.js typecheck, eight web tests, lint and static export pass on sandbox.


## 0.3.0-dev.4 automated catalog scans

The catalog scanner runs the same resolver as an interactive model check. Regression tests exercise 300 unique compatible repositories across overlapping cursor pages, a partial batch followed by a reloaded checkpoint, cache reuse without duplicate metadata requests, cancellation with the pending model retained, authenticated scan controls, transient-error retry, and foreign continuation rejection. They verify that metadata scans create no model deployments or install jobs.

Artifact tests reject MLX quantization stored under `quantization`, embedding/reranking tasks that use causal-LM architectures, missing chat templates, remote tokenizer code, and missing safetensors shards. Live discovery exposed misleading `text-generation` tags on MLX and embedding repositories; previously accepted development results were invalidated and checked again after correcting the resolver. Such results were never deployed as the expanded production catalog.

Browser tests retain rejected results in full Hub browsing while omitting them from candidates, preserving recipes already resolved successfully. The UI distinguishes metadata compatibility from actual inference validation and renders recipe cards in increments of 24. Older control-plane resource plans are cached for up to 30 seconds and invalidated by deployment changes to avoid repeatedly requesting hundreds of plans during polling.

Safari exercised the real preview's resume and pause controls, confirmed that progress survives a reload, and loaded additional recipe cards beyond the initial 24. The catalog and scan summary were visually checked at 320 x 844 in light and dark themes without visible horizontal overflow. Sandbox Go race/vet, Windows cross-compilation, Next.js typecheck, nine web tests, lint, and production export passed. A shutdown regression distinguishes service restart from an explicit user pause so only the former resumes automatically.

## 0.3.0-dev.5 launch flow

Catalog discovery and compatibility checks remain backend operations. The store no longer displays scanner progress, pause/resume controls, recipe-check buttons, or maturity diagnostics. The prepared catalog loads in groups of 24; complete Hugging Face browsing remains separate. Install and Start compute the resource plan internally and launch immediately when resources fit. A plan requiring eviction still requires explicit confirmation, and the backend rechecks admission atomically. Custom runtime tuning is an advanced administration concern, not a prerequisite for ordinary installation.

On RTX 3080, four newly discovered pinned repositories completed installation and public API inference: Qwen2 1.5B Instruct AWQ, JunHowie Qwen3 0.6B GPTQ Int4, unsloth Llama 3.2 1B Instruct, and unsloth Qwen2.5 Coder 0.5B Instruct. Each then restarted from the retained cache and repeated nonstream and SSE requests. AWQ and GPTQ also served simultaneous public SSE requests in both rounds. The original Qwen3 and Qwen3.5 deployments were restored after each round. Readiness means startup and a valid model response; exact-answer quality is not an installation acceptance criterion.

Intel Arc 130T also passed installation, startup, nonstream/SSE, cached restart, and a second request round for official OpenVINO INT8 Qwen3 0.6B, Qwen2.5 Coder 0.5B, and Qwen2 1.5B. Both rounds included concurrent streaming from the two smaller models and all three original models, with five successful responses. No manual runtime settings were needed. The catalog contains 603 NVIDIA recipes after 1,710 metadata checks and 103 Intel recipes after 445 checks. These are artifact/configuration checks; only the named samples were exercised for inference in this batch.

## 0.3.0-dev.6 store and endpoint visibility

The store uses one continuous list, with prepared models followed by additional Hugging Face results. It removes the two scope buttons and the sorting explanation, while preserving category/search filters and incremental loading. Additional Hub results exclude repositories already in the prepared catalog. Three consecutive pages containing only known repositories stop automatic paging until the user continues. Endpoint, copy, and test-command controls are rendered only for ready deployments.

An Intel host reboot exposed a missing Windows portproxy listener despite a healthy native service. Re-adding the exact existing rule recovered public access. The dedicated gateway repair task then completed successfully without disturbing a healthy listener. Public authentication, model hostname isolation, and simultaneous SSE responses from all three original Intel models passed again after recovery.

## 0.3.0-dev.7 launch navigation and publisher ranking

Install and Start open the selected model's chat, image, or audio workspace immediately. Loading forms accept drafts but cannot submit until that model is ready. Progress labels reflect existing runtime details and deployment phases. Recent completion banners reopen the selected workspace. Failed admission does not navigate or dismiss the resource plan. Ready deployments appear first and catalog count headings are removed.

Sandbox Go race tests and vet pass. Next.js typecheck, 16 regression tests, lint, and static export pass. Safari exercised image and audio installation against a deterministic API fixture: immediate navigation, disabled submission during preparation, download/loading/ready banners, preserved image prompt after switching tabs, and completion navigation. This fixture validates UI behavior, not real inference. Model endpoint controls disappear when stopped.

Official-publisher metadata yields concise incompatibility hints, including NVIDIA NVFP4. Full pinned artifact validation is still required for runnable recipes. Tests cover publisher lookalikes, known recipe precedence, unsupported quantization, and resource-first ordering followed by official publisher and download count. Download counts are persisted separately from immutable recipes. A live metadata pass collected counts for all 603 NVIDIA and 103 Intel catalog repositories. Previously paused scanner checkpoints retain their pending work and feed cursors; new official feeds are added only to idle or completed checkpoints.

## 0.4.0-dev.1 local Space applications

The initial catalog contains local adaptations of Gustavosta/MagicPrompt-Stable-Diffusion and skytnt/anime-remove-background, pinned separately to their Space source and model revisions. Both use one tested Linux CPU image with dependency hashes, separate data volumes, four-core CPU limits, 4 GiB memory limits, a read-only root filesystem, dropped Linux capabilities, and no privilege escalation. The storefront ranks these apps by readiness and Hugging Face likes, independently of model download counts.

A native Windows Gradio experiment installed into a dedicated preview environment but failed when Windows Application Control rejected a pandas extension. The experiment did not change the installed OpenVINO runtime or Windows protection policy. The delivered architecture uses Linux containers on both hosts. Intel retains native Arc model inference and gains a separate application WSL distro; NVIDIA reuses its existing Docker host.

The sandbox image check installed both pinned models and exercised their real Gradio APIs concurrently. Round one returned 1,069 characters of generated prompts and a 512 x 714 RGBA PNG with alpha extrema 0 and 254. Both containers were removed and recreated from the retained cache. Round two returned 1,023 prompt characters and another valid transparent PNG with the same dimensions and alpha range. The check also verified loopback-only published ports, read-only root filesystems, memory limits, and rejection of requests without the private worker header. Temporary validation containers and volumes were removed afterward.

Gateway integration tests exercise unrecognized hosts, cross-origin rejection, existing model Host preservation, browser-only management, single-use app-bound launch tickets, private credential stripping, upstream cookie stripping, stop, cached restart, and uninstall. The worker API and UI checks are separate from catalog metadata checks. Arbitrary Hugging Face Spaces are not treated as runnable merely because their metadata lists Gradio or Docker.

Both Windows hosts also passed two real inference rounds through the TypeScript gateway, including application HTML, JavaScript assets, configuration, uploads, SSE, and generated image URLs. Intel generated 714 and 777 prompt characters; NVIDIA generated 890 and 696. Both produced 512 x 714 RGBA PNGs in both rounds. The second round followed stopping and restarting both apps from their caches. Concurrent model SSE completed on Intel Qwen2.5 and NVIDIA SmolLM2 without changing the existing ready model set. These previews used port 11848, not the public gateway. `apps/test-gateway.py` repeats this operator-only check against a selected installed gateway.

Seven TypeScript tests additionally cover concurrent resource admission, cancellation while downloading, retries, active-request protection, health failures with failed cleanup, and restoration of desired state. Memory fixtures are independent of the CI runner's RAM capacity; container inference is tested separately with actual memory limits.

## 0.4.0-dev.2 batch application discovery and management

A backend batch inspected 1,000 Hugging Face Spaces without executing their code. Eleven matched explicit single-model Transformers pipelines and artifact checks. Eight distinct pinned models passed actual CPU inference, worker authentication, HTML, and two fresh container starts using retained caches. The other three were excluded after runtime failures: incomplete BEiT labels, incompatible EnViT5 tokenizer data, and unavailable Marian tokenizer support. The shipping catalog contains those eight validated adaptations plus the two preceding reviewed applications. Metadata candidates alone are never promoted.

The shared runtime covers generated text, six text/emotion classifiers, and summarization in this batch. It uses a packaged local Gradio UI, not arbitrary upstream Python or an exact copy of each original frontend. Legacy PyTorch state dictionaries load with weights_only enabled and remote model code disabled. CI repeats inference and cached restart for every promoted pipeline, in addition to the two original apps. A failed or empty strict validation exits unsuccessfully.

Real container tests exposed and fixed Linux Docker stdin handling for worker credentials and conflicting Transformers offline parameters. Worker secrets now pass through the child environment, including WSLENV on Windows, without secret values in command arguments. Inference remains offline after pinned weight download.

Sandbox web typecheck, 18 tests, lint, and static export passed. Seven gateway/lifecycle tests and four source-inspector tests passed. Safari confirmed the login form is centered in the viewport with a single login heading. Installed applications share the Models list, ready services appear first, and start/stop/open controls are available in both views. The additional Hub section is titled 尚未驗證或支援.

## 0.4.0-dev.2 applications on the NVIDIA GPU (#53 to #57)

The application image now carries torch 2.8.0+cu128 and onnxruntime-gpu 1.26.0: 12.6 GB, and 4,498,201,793 bytes as `docker save | gzip -1` (the CPU image was 558,189,831). CI is disabled, so the `application-image` and `installer` jobs did not run on this image. Furnace ran the store's validator with the GPU instead (`AIAS_TEST_GPU=1 node dist/validate.js`), two rounds of real inference per app.

On furnace (RTX 3080), 12 of the 13 store apps ran on the GPU: MagicPrompt, Anime Remove Background, the 8 pipeline adaptations, the Image Upscaling Playground original (onnxruntime 1.20 swapped to onnxruntime-gpu 1.20.0) and the CPU-only Zero-Shot original (its pipeline moved to device 0). Image to Line Drawings stays on CPU with `app-chose-cpu`, because its own code pins the model there. Made apps stay on CPU with `no-framework`.

| Picture, upscaler modelx2 | CPU, 4 GiB limit | GPU |
| --- | --- | --- |
| 12 MP, `upscale()` | 9.01 s | 4.49 s |
| 24.5 MP, through the public gateway | about 180 s, thrashing at the memory limit | 23.7 s, 22.3 s |

Of the 24.5 MP run, inference is about 6 s; the rest is upload, decoding and encoding the 98 MP result. Peak VRAM was 9,935 MiB with qwen35 loaded: Windows paged qwen35 out for the burst instead of failing, and 3 chats right after took 0.89, 0.27 and 0.30 s. modelx4 at 24.5 MP passed 4 GiB of RAM in 17 s, and the gateway restarted the container the kernel killed. A 31 MP picture is refused in 0.1 s.

Deploying #56 recreated the model service, which then treated the apps' VRAM as a foreign program's and did not restore qwen35 for about 5 minutes. #57 saves the last report as `applications-gpu.json` and loads it before restore.

Intel path, checked without the Intel laptop (it is off the tailnet): the model service reports the Arc GPU with `shared_memory`, so placement gives every app `no-gpu` and never passes `--gpus`. The dev.1 Go service on the laptop has no `PUT /api/v1/applications/gpu`; the gateway logs the failed report and goes on. On furnace, the new image run with `AIAS_GPU=0` and no GPU device reported `torch.cuda.is_available()` false and computed with torch on CPU. Original Spaces prepared on Intel still install the CUDA builds of torch and onnxruntime and use them on CPU. The image has not run on the Intel laptop itself, and no MSI carries it (#60).

