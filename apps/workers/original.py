"""Run a Space's own code, pinned to one revision.

Preparation runs behind the door's proxy, which reaches only the Hub and the
package indexes. It downloads the source, installs the requirements in a
virtual environment over the image's packages, and imports the app once so
it downloads its weights. It then writes /data/lock.json: the exact packages
and the model revisions in the cache. A recipe that carries a lock installs
those exact packages and fails if a model has changed since validation.
Serving runs with no network at all.
"""
import inspect
import json
import os
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

SPEC = {}
# launch() options that only change how the page looks or which of the Space's own files it serves.
FORWARDED = {"theme", "css", "css_paths", "js", "head", "head_paths", "allowed_paths", "favicon_path", "i18n"}
OPTIONS = {}


def configure(spec):
    SPEC.update(spec)


def _source(data: Path) -> Path:
    return data / "src"


def _installed(name):
    import importlib.metadata as metadata
    try:
        metadata.version(name)
        return True
    except metadata.PackageNotFoundError:
        return False


def _models(cache: Path):
    """Return {repo: commit} for every repository the app downloaded."""
    found = {}
    hub = cache / "hub"
    for entry in sorted(hub.glob("*--*")) if hub.exists() else []:
        kind, _, name = entry.name.partition("--")
        if kind not in ("models", "datasets", "spaces"):
            continue
        snapshots = sorted(path.name for path in (entry / "snapshots").glob("*")) if (entry / "snapshots").exists() else []
        if snapshots:
            found[f"{kind}/{name.replace('--', '/')}"] = snapshots
    return found


# The CUDA image carries CUDA 12 and cuDNN 9 (from its CUDA build of torch). onnxruntime-gpu builds for
# them from 1.19 to 1.26; 1.27 and later need CUDA 13, so those, like older ones, stay the CPU build.
# The CPU image keeps every package as the Space pinned it and takes torch from the CPU index.
VARIANT = os.environ.get("AIAS_IMAGE_VARIANT", "cuda")
CUDA = VARIANT == "cuda"
TORCH_INDEX = "https://download.pytorch.org/whl/cu128" if CUDA else "https://download.pytorch.org/whl/cpu"


def gpu_package(line: str) -> str:
    """The GPU build of a pinned package, or the line unchanged: the validated versions stay."""
    if not CUDA:
        return line
    name, _, version = line.partition("==")
    key = name.lower().replace("_", "-")
    if key == "onnxruntime" and (1, 19) <= tuple(int(part) for part in version.split(".")[:2] if part.isdigit()) < (1, 27):
        return f"onnxruntime-gpu=={version}"
    if key in ("torch", "torchvision", "torchaudio") and version.endswith("+cpu"):
        return f"{name}=={version[:-4]}+cu128"
    return line


def prepare(data: Path):
    from huggingface_hub import snapshot_download

    source = _source(data)
    snapshot_download(repo_id=SPEC["space"], repo_type="space", revision=SPEC["revision"], local_dir=str(source))
    venv = data / "venv"
    # The environment's builds belong to one image variant (before the marker, only the CUDA image made
    # environments). Another variant starts from an empty environment, not one with mixed builds.
    marker = venv / "aias-variant"
    if venv.exists() and (marker.read_text().strip() if marker.exists() else "cuda") != VARIANT:
        shutil.rmtree(venv)
    if not (venv / "bin" / "python").exists():
        subprocess.run([sys.executable, "-m", "venv", "--system-site-packages", str(venv)], check=True)
        marker.write_text(VARIANT + "\n")
    # Large wheels unpack in temporary space: keep it on the app volume, not the container's small /tmp.
    temporary = data / "tmp"
    temporary.mkdir(exist_ok=True)
    os.environ["TMPDIR"] = str(temporary)
    pip = [str(venv / "bin" / "pip"), "install", "--no-cache-dir", "--disable-pip-version-check", "--progress-bar", "off",
           "--extra-index-url", TORCH_INDEX]
    lock = SPEC.get("lock")
    if lock:
        # The exact set that passed validation, nothing resolved fresh.
        locked = data / "lock-packages.txt"
        locked.write_text("\n".join(gpu_package(line) for line in lock["packages"]) + "\n")
        subprocess.run(pip + ["--no-deps", "-r", str(locked)], check=True)
    else:
        # Keep the image's build of torch: a requirement that needs another build fails here, not later.
        import importlib.metadata as metadata
        constraints = data / "constraints.txt"
        constraints.write_text("\n".join(f"{name}=={metadata.version(name)}" for name in ("torch", "torchvision", "torchaudio") if _installed(name)) + "\n")
        # Hugging Face's Space image has requests, and Spaces rely on it without listing it.
        command = pip + ["-c", str(constraints), f"gradio=={SPEC['sdk_version']}", "requests"]
        requirements = source / "requirements.txt"
        if requirements.exists():
            command += ["-r", str(requirements)]
        subprocess.run(command, check=True)
        # A requirement on onnxruntime installs the CPU build: swap in the GPU build of the same version.
        installed = subprocess.run([str(venv / "bin" / "pip"), "freeze", "--local", "--disable-pip-version-check"], check=True, capture_output=True, text=True).stdout.split()
        swaps = [gpu_package(line) for line in installed if gpu_package(line) != line]
        if swaps:
            subprocess.run([str(venv / "bin" / "pip"), "uninstall", "--yes", "--disable-pip-version-check", *(line.split("==")[0] for line in installed if gpu_package(line) != line)], check=True)
            subprocess.run(pip + ["--no-deps", *swaps], check=True)
    # Import the app once so it downloads what it needs. launch() ends the run.
    subprocess.run([str(venv / "bin" / "python"), __file__, "warm", "--data", str(data)], check=True, timeout=30 * 60, env={**os.environ, "AIAS_SPEC_APP": SPEC["app_file"]})
    frozen = subprocess.run([str(venv / "bin" / "pip"), "freeze", "--local", "--disable-pip-version-check"], check=True, capture_output=True, text=True).stdout.split()
    models = _models(data / "cache")
    if lock:
        changed = sorted(repo for repo, commits in models.items() if commits != lock["models"].get(repo))
        if changed:
            raise SystemExit("A model changed since validation: " + ", ".join(changed))
    subprocess.run(["rm", "-rf", str(temporary)], check=False)
    (data / "lock.json").write_text(json.dumps({"packages": sorted(line for line in frozen if "==" in line), "models": models}))


def _run(data: Path, app_file: str, on_launch):
    import gradio as gr

    source = _source(data)
    os.chdir(source)
    sys.path.insert(0, str(source))
    sys.argv = [app_file]
    captured = []

    def launch(self, *args, **kwargs):
        captured.append(self)
        OPTIONS.update({key: value for key, value in kwargs.items() if key in FORWARDED})
        on_launch()

    gr.blocks.Blocks.launch = launch
    scope = runpy.run_path(str(source / app_file), run_name="__main__")
    demo = captured[0] if captured else scope.get("demo")
    if not isinstance(demo, gr.blocks.Blocks):
        raise SystemExit("The Space did not create a Gradio interface.")
    return demo


def mount_options(data: Path):
    """launch() options this Gradio version accepts at mount time, with paths kept inside the Space's source."""
    import gradio as gr

    accepted = set(inspect.signature(gr.mount_gradio_app).parameters)
    source = _source(data).resolve()
    options = {}
    for key, value in OPTIONS.items():
        if key not in accepted:
            continue
        if key == "allowed_paths":
            value = [str(Path(path).resolve()) for path in value or [] if Path(path).resolve().is_relative_to(source)]
        options[key] = value
    return options


class _Ready(Exception):
    pass


def create(data: Path):
    return _run(data, SPEC["app_file"], lambda: None)


if __name__ == "__main__" and sys.argv[1:2] == ["warm"]:
    data = Path(sys.argv[sys.argv.index("--data") + 1])
    os.environ["HF_HOME"] = str(data / "cache")

    def stop():
        raise _Ready()
    try:
        _run(data, os.environ["AIAS_SPEC_APP"], stop)
    except _Ready:
        pass
    print("warm")
