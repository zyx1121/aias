# SPDX-License-Identifier: MIT
# Adapted from Gustavosta/MagicPrompt-Stable-Diffusion, revision in NOTICE.md.
from huggingface_hub import snapshot_download

import accelerator

REPO = "Gustavosta/MagicPrompt-Stable-Diffusion"
REVISION = "c2dfdbff1007791b5952aff9c02e622a0461f914"


def prepare(data):
    snapshot_download(REPO, revision=REVISION, allow_patterns=["*.json", "*.txt", "*.safetensors"])


def create(data):
    import gradio as gr
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    torch.set_num_threads(4)
    device = "cuda" if accelerator.enabled() and torch.cuda.is_available() else "cpu"
    model_path = snapshot_download(REPO, revision=REVISION, allow_patterns=["*.json", "*.txt", "*.safetensors"], local_files_only=True)
    tokenizer = AutoTokenizer.from_pretrained(model_path, local_files_only=True)
    model = AutoModelForCausalLM.from_pretrained(model_path, use_safetensors=True, local_files_only=True).eval().to(device)
    def generate(text):
        text = text.strip()
        if not text or len(text) > 500:
            raise gr.Error("Enter between 1 and 500 characters.")
        inputs = tokenizer(text, return_tensors="pt", truncation=True, max_length=128).to(device)
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=80, num_return_sequences=4, do_sample=True, temperature=0.9, pad_token_id=tokenizer.eos_token_id)
        return "\n\n".join(tokenizer.decode(row, skip_special_tokens=True) for row in output)
    with torch.inference_mode():
        model.generate(**tokenizer("A forest", return_tensors="pt").to(device), max_new_tokens=1, pad_token_id=tokenizer.eos_token_id)
    with gr.Blocks(title="MagicPrompt", delete_cache=(300, 3600)) as demo:
        gr.Markdown("# MagicPrompt\nExpand a short idea into image-generation prompts. Runs locally.\n\nBased on [Gustavosta's Space](https://huggingface.co/spaces/Gustavosta/MagicPrompt-Stable-Diffusion), MIT license.")
        text = gr.Textbox(label="Initial text", placeholder="A quiet forest at sunrise", max_length=500)
        output = gr.Textbox(label="Generated prompts", lines=12)
        button = gr.Button("Generate", variant="primary")
        button.click(generate, text, output, api_name="generate")
    return demo
