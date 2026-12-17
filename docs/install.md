# Install and configure

## Install

Download `aias-0.4.0-dev.3-x64.msi` from [GitHub Releases](https://github.com/zyx1121/aias/releases/tag/v0.4.0-dev.3). This development build is unsigned. It targets an administrator account on Windows 11 x64 with a supported NVIDIA or Intel GPU, a current Windows driver, and sufficient disk space for the selected recipes. WSL 2 is required for NVIDIA inference and for application containers on both GPU vendors.

Run the MSI. Its launcher requests elevation and inspects hardware, selects the matching inference runtime, and starts the Go service and static Next.js app. If WSL needs a restart, setup registers a continuation task for the installing user. Open **AIAS** from the Start menu to continue setup or open the local login page.

The MSI contains the prebuilt service image, native Go executable, static web app, and Intel inference dependencies; it does not compile Go or Next.js on the target PC. Intel does not need Docker or WSL for inference. Docker engine images and model weights are installed only when a recipe is selected. The store URL is `http://127.0.0.1:11402`; the underlying Go model service remains on port 11400. The MSI also includes a signed Node.js runtime and the CPU application image; NVIDIA hosts download the CUDA application image at setup (see below). Intel applications use a dedicated `aias-applications` WSL distro; Intel model inference stays native.

### What the MSI contains

| Part | In the MSI | Notes |
|---|---|---|
| Go service (`aias-server.exe`) and its Linux image (`server-image.tar.gz`) | Yes | |
| Static web app, launcher, setup scripts | Yes | |
| Signed Node.js runtime and the application gateway (`apps/dist`) | Yes | |
| Native OpenVINO runtime for Intel inference | Yes | |
| CPU application image (`apps/runtime-image.tar.gz`, tag `aias-apps:sha-<commit>-cpu`) | Yes | About 0.6 GB. Intel hosts use it. |
| CUDA application image (tag `aias-apps:sha-<commit>`) | No: only its manifest, `apps/runtime-image-cuda.json` | About 4.5 GB compressed. NVIDIA hosts download it at setup. |
| Inference engine images and model weights | No | Downloaded when a recipe is installed. |

A file in an MSI cabinet must stay under 2 GB ([Windows Installer team](https://learn.microsoft.com/en-us/archive/blogs/windows_installer_team/what-are-the-upper-limits-of-the-cab-file-format)), so the CUDA image cannot ship inside the MSI. On an NVIDIA host, setup runs `scripts/install-gpu-image.ps1`:

1. It reads the image tag and its release parts from `apps/runtime-image-cuda.json`. Each part is under 2 GiB and pinned by SHA-256.
2. It checks for about 4 times the download size free on the cache drive.
3. It downloads each part to `C:\ProgramData\aias\downloads\cuda-image` with a progress bar, retrying 5 times, and checks its SHA-256.
4. It loads the parts into Docker in the `aias` distro, then deletes them.

A download that stops resumes from where it stopped the next time the script or setup runs. A part with the wrong SHA-256 is deleted and downloaded again on the next run.

Offline, setup still finishes: applications run on the CPU image, and setup prints the 2 commands to run later. To install the GPU image on a PC with no network, download the parts from the release page on another PC, copy them to `C:\ProgramData\aias\downloads\cuda-image`, and run as administrator:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:ProgramFiles\AIAS Store\scripts\install-gpu-image.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:ProgramFiles\AIAS Store\scripts\install-apps.ps1" -Distro aias
```

An Intel host never downloads the CUDA image: its applications cannot use CUDA.

`install-apps.ps1` rewrites only the keys it owns in `C:\ProgramData\aias\applications.json` (`port`, `domain`, `upstreamPort`, `state`, `root`, `distro`, `image`). It keeps the others (`writer`, `model`, `gpu`) and saves the previous file as `applications.json.bak`.

For unattended installation, install the files and then provision under the Windows account that owns the WSL distro:

```powershell
msiexec /i aias-0.4.0-dev.3-x64.msi /qn /norestart
& "$env:ProgramFiles\AIAS Store\scripts\install.ps1"
```

Do not run WSL provisioning as `SYSTEM`; WSL distributions belong to a Windows user. Removing the MSI retains model data. Stop `aias-native` before uninstalling an Intel installation; use the included cleanup script to remove its scheduled tasks and model data completely. To remove the runtime and all models deliberately, run `scripts/uninstall.ps1` as the owning administrator before removing the MSI. The legacy v0.1 uninstaller also deletes the shared distro and must not be used as an upgrade step.

Public access requires a TLS gateway and an explicit node domain. See [network setup](network.md). Worker ports remain loopback-only. The public gateway forwards to the application gateway, which preserves the authenticated Go model routes and serves isolated application hosts.

## Configure

For NVIDIA, set node configuration in `/opt/aias/.env` inside WSL. For Intel, set `{"domain":"intel.aias.zyx.tw"}` in `C:\ProgramData\aias\node.json` and restart the `aias-native` scheduled task while idle. Keep keys and model state in the existing `aias-state` volume.

| Setting | Purpose | Default |
|---|---|---|
| `AIAS_PUBLIC_DOMAIN` | Allowed node hostname and single-label model subdomains | Local access only |
| `AIAS_IMAGE` | Packaged service image, or an immutable `sha-<commit>` tag | `aias-server:0.4.0-dev.3` |
| `AIAS_STATE` | Service state, account hash, session signing secret and inference key | `/state` |
| `AIAS_HARDWARE_FILE` | Windows inventory, refreshed by `aias-hardware` | `/host/hardware.json` |
| `AIAS_AUDIO_WORK` | Shared bounded audio decoding workspace | `/work` |
| `AIAS_OUT` | Generated output | `/out` |
| `AIAS_ADMIN_USERNAME` / `AIAS_ADMIN_PASSWORD` | Initial account, read only when `account.json` does not exist | `user` / `user` |

The scheduler reserves 1,024 MiB for the desktop and 512 MiB as a safety margin. Recipe estimates include runtime memory and bounded context. Disk estimates conservatively include fresh engine downloads, unpacking and weights; shared caches can reduce actual usage. Disk admission uses the smaller of WSL free space and the Windows volume containing its VHDX. Intel Arc shares system RAM, so its admission budget reserves 4 GiB for Windows and counts models once against available RAM. OpenVINO GPU execution is enabled; CPU and NPU inference are not enabled by device detection alone.
