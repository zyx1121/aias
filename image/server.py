"""Bounded image inference worker. Deployment and scheduling belong to the Go server."""
import asyncio
import base64
import io
import json
import os
import secrets
import threading
import time

import torch
import uvicorn
from diffusers import AutoPipelineForImage2Image, AutoPipelineForText2Image
from huggingface_hub import hf_hub_download
from PIL import Image
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

MODEL = os.environ.get("IMAGE_MODEL", "stabilityai/sd-turbo")
REVISION = os.environ.get("IMAGE_REVISION") or "b261bac6fd2cf515557d5d0707481eafa0485ec2"
with open(hf_hub_download(MODEL, "model_index.json", revision=REVISION, local_files_only=True)) as config:
    pipeline_config = json.load(config)
if pipeline_config.get("_class_name") not in ("StableDiffusionPipeline", "StableDiffusionXLPipeline"):
    raise RuntimeError("Unsupported Diffusers pipeline")
TURBO = MODEL in ("stabilityai/sd-turbo", "stabilityai/sdxl-turbo")
Image.MAX_IMAGE_PIXELS = 16_000_000
pipe = AutoPipelineForText2Image.from_pretrained(
    MODEL, revision=REVISION, torch_dtype=torch.float16, variant="fp16", use_safetensors=True,
    local_files_only=True,
)
image_pipe = AutoPipelineForImage2Image.from_pipe(pipe)
# One pipeline owns the shared modules and offload hooks at a time.
# Offload bounds SDXL memory without silently spilling CUDA allocations into WSL RAM.
pipe.enable_model_cpu_offload()
pipe.enable_attention_slicing()
image_pipe.enable_attention_slicing()
torch.cuda.empty_cache()
lock = threading.Lock()


def render(body):
    prompt = body.get("prompt", "")
    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 2000:
        raise ValueError("Prompt must contain 1 to 2000 characters")
    width, height = body.get("width", 512), body.get("height", 512)
    steps = body.get("steps", 4 if TURBO else 25)
    if type(width) is not int or type(height) is not int or width not in (256, 384, 512) or height not in (256, 384, 512):
        raise ValueError("Image dimensions must be 256, 384 or 512")
    if type(steps) is not int or not 1 <= steps <= 50:
        raise ValueError("Steps must be 1 to 50")
    guidance = body.get("guidance_scale", 0.0 if TURBO else 7.5)
    if type(guidance) not in (int, float) or not 0 <= guidance <= 15:
        raise ValueError("Guidance scale must be 0 to 15")
    seed = body.get("seed")
    if seed is None:
        seed = secrets.randbelow(2**31)
    if type(seed) is not int or not 0 <= seed < 2**31:
        raise ValueError("Invalid seed")
    kwargs = dict(prompt=prompt, width=width, height=height, num_inference_steps=steps,
                  guidance_scale=guidance, generator=torch.Generator("cuda").manual_seed(seed))
    selected = pipe
    if source := body.get("image"):
        if not isinstance(source, str) or len(source) > 11_000_000:
            raise ValueError("Reference image is too large")
        if source.startswith("data:"):
            source = source.split(",", 1)[1]
        data = base64.b64decode(source, validate=True)
        with Image.open(io.BytesIO(data)) as original:
            original.load()
            kwargs["image"] = original.convert("RGB").resize((width, height))
        strength = body.get("strength", 0.75)
        if not isinstance(strength, (int, float)) or not 0.25 <= strength <= 1:
            raise ValueError("Strength must be 0.25 to 1")
        kwargs["strength"] = strength
        kwargs["num_inference_steps"] = max(steps, int(1 / strength + 0.999))
        selected = image_pipe
    with lock, torch.inference_mode():
        # from_pipe shares components; reset hooks before switching txt2img/img2img.
        pipe.remove_all_hooks()
        image_pipe.remove_all_hooks()
        selected.enable_model_cpu_offload()
        started = time.monotonic()
        torch.cuda.reset_peak_memory_stats()
        try:
            result = selected(**kwargs).images[0]
            output = io.BytesIO()
            result.save(output, format="PNG")
            return output.getvalue(), dict(model=MODEL, seed=seed, width=width, height=height,
                                           elapsed_s=round(time.monotonic()-started, 2),
                                           gpu_peak_mib=round(torch.cuda.max_memory_allocated()/2**20))
        finally:
            torch.cuda.empty_cache()


async def generate(request: Request):
    try:
        raw = await request.body()
        if len(raw) > 12 << 20:
            return JSONResponse({"error": "Request too large"}, status_code=413)
        body = json.loads(raw)
        image, metadata = await asyncio.to_thread(render, body)
        return Response(image, media_type="image/png", headers={"X-Aias-Result": json.dumps(metadata)})
    except (ValueError, TypeError, KeyError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except torch.cuda.OutOfMemoryError:
        return JSONResponse({"error": "Out of GPU memory; stop other models and retry"}, status_code=507)


async def health(_: Request):
    return JSONResponse({"ok": True, "model": MODEL, "capabilities": ["text-to-image", "image-to-image"]})

app = Starlette(routes=[Route("/health", health), Route("/generate", generate, methods=["POST"])])
if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8300)
