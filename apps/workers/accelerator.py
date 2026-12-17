"""Give an app the GPU without editing its code.

The store starts an app with the NVIDIA device when the host has one (AIAS_GPU=1).
Before the app's code runs, this module makes the frameworks it uses pick the GPU:
onnxruntime sessions get the CUDA provider when the app names no provider, and
transformers pipelines get device 0, which moves their inputs by itself. Raw torch
code keeps the device its author chose: moving tensors behind its back breaks it.

The module also records what the app really used, so the store's page can say
GPU or CPU, and why CPU.
"""
import importlib.abc
import importlib.util
import os
import sys

# Grow GPU memory only as far as a run needs, and skip the exhaustive convolution search:
# at 24.5 MP this halves an upscaler's peak (8.9 to 5.9 GiB) and makes it faster.
CUDA_OPTIONS = {"arena_extend_strategy": "kSameAsRequested", "cudnn_conv_algo_search": "HEURISTIC"}

# Reasons the page shows when an app runs on CPU.
NO_GPU = "no-gpu"              # The host has no NVIDIA GPU, or the store gave this app none.
NO_FRAMEWORK = "no-framework"  # The app computes with nothing that can use a GPU.
APP_CHOSE_CPU = "app-chose-cpu"  # The app's own code places its model on CPU.
GPU_LOST = "gpu-lost"          # The container has the device, but CUDA does not start.
NO_GPU_BUILD = "no-gpu-build"  # The app pins a framework version with no build for the image's CUDA.

_used = {"onnxruntime": set(), "fallback": False}
_seen = set()


def enabled() -> bool:
    return os.environ.get("AIAS_GPU") == "1"


def _patch_onnxruntime(module):
    if not enabled() or "CUDAExecutionProvider" not in module.get_available_providers():
        return
    original = module.InferenceSession.__init__

    def init(self, path_or_bytes, sess_options=None, providers=None, provider_options=None, **kwargs):
        given = providers is None and provider_options is None
        if given:
            providers = [("CUDAExecutionProvider", CUDA_OPTIONS), "CPUExecutionProvider"]
        original(self, path_or_bytes, sess_options, providers, provider_options, **kwargs)
        used = self.get_providers()[0]
        _used["onnxruntime"].add(used)
        # The store asked for CUDA and onnxruntime fell back: the GPU, not the app, is the reason.
        _used["fallback"] |= given and used != "CUDAExecutionProvider"

    module.InferenceSession.__init__ = init


def _patch_pipelines(module):
    # transformers is a lazy module: patch the submodule that defines pipeline(), once it has run.
    if not enabled():
        return
    original = module.pipeline

    def pipeline(*args, **kwargs):
        import torch
        device = kwargs.get("device")
        # A pipeline moves its own inputs, so a CPU choice (-1, "cpu" or none) can move safely.
        if torch.cuda.is_available() and kwargs.get("device_map") is None and (device is None or device == -1 or str(device) == "cpu"):
            kwargs["device"] = 0
        return original(*args, **kwargs)

    module.pipeline = pipeline


_PATCHES = {"onnxruntime": _patch_onnxruntime, "transformers.pipelines": _patch_pipelines}


class _Finder(importlib.abc.MetaPathFinder):
    """Patch a framework right after its first import, so apps that never import it pay nothing."""

    def find_spec(self, name, path=None, target=None):
        if name not in _PATCHES or name in _seen:
            return None
        _seen.add(name)
        spec = importlib.util.find_spec(name)
        if spec is None or spec.loader is None:
            return None
        loader = spec.loader
        run = loader.exec_module

        def exec_module(module):
            run(module)
            try:
                _PATCHES[name](module)
            except Exception as error:  # A failed patch leaves the app on CPU, never broken.
                print(f"accelerator: {name} stays on CPU: {error}", file=sys.stderr, flush=True)

        loader.exec_module = exec_module
        return spec


def install():
    sys.meta_path.insert(0, _Finder())


def status() -> dict:
    """GPU or CPU for the store's page, with the reason when CPU."""
    sessions = _used["onnxruntime"]
    torch = sys.modules.get("torch")
    cuda = bool(torch and torch.cuda.is_available()) if enabled() else False
    if "CUDAExecutionProvider" in sessions or (cuda and torch.cuda.memory_allocated() > 0):
        return {"device": "gpu"}
    if not enabled():
        return {"device": "cpu", "reason": os.environ.get("AIAS_GPU_REASON") or NO_GPU}
    ort = sys.modules.get("onnxruntime")
    if ort is not None and not sessions:
        # Sessions opened per request: the next one gets CUDA if the provider loads.
        if "CUDAExecutionProvider" in ort.get_available_providers():
            return {"device": "gpu"}
        return {"device": "cpu", "reason": GPU_LOST if ort.get_device() == "GPU" else NO_GPU_BUILD}
    if sessions:
        return {"device": "cpu", "reason": GPU_LOST if _used["fallback"] else APP_CHOSE_CPU}
    if torch is not None:
        return {"device": "cpu", "reason": APP_CHOSE_CPU if cuda else GPU_LOST}
    return {"device": "cpu", "reason": NO_FRAMEWORK}
