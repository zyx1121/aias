# Development validation

This document records evidence for `0.2.0-dev.1` on king. It does not claim validation on hardware or fresh-machine flows that were not exercised.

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

A clean Windows machine without WSL, actual reboot continuation, Intel/NPU/CPU execution, and RTX 50-series AudioCraft. The development MSI is unsigned. Successful upgrade on king is not evidence of a fresh-machine reboot test. All recipes remain experimental, since one GPU is not a compatibility matrix.


## 0.3.0 development validation

Intel laptop: ASUS Vivobook 14, Core Ultra 5 225H, Intel Arc 130T driver 32.0.101.8132, 32 GiB RAM. OpenVINO 2026.2 detected CPU, GPU, and NPU. GPU inference was exercised with pinned OpenVINO Qwen3 0.6B INT4 and Qwen2.5 1.5B INT4. Both models stayed loaded and returned streamed responses through the Go API. NPU detection is inventory only; NPU inference is not enabled.

The shared resolver verifies immutable HF revisions, safe architecture families, safetensors or complete OpenVINO IR, and conservative resource estimates. Tests cover rejected gated/remote-code/quantized/oversized formats, persistent aliases, revision pinning, and shared-memory admission with busy-model protection. Windows builds use a native resource adapter and job objects that terminate owned workers with the control plane.

The MSI bundles both backend executables and native Python inference dependencies. CI checks the actual installed Windows control plane, login, static UI, and RAM/disk inventory without claiming GPU execution on the hosted runner. Fresh NVIDIA WSL reboot-continuation remains a separate validation requirement.
