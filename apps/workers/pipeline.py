"""Shared local UI for statically discovered single-model Transformers Spaces."""
import re

import accelerator

SPEC = {}
TASKS = {"text-classification", "fill-mask", "question-answering", "image-classification", "text-generation", "summarization", "translation", "text2text-generation"}
PATTERNS = ["*.json", "*.txt", "*.model", "*.spm"]


def configure(spec):
    global SPEC
    if spec.get("weights") not in {"safetensors", "pytorch"} or spec.get("task") not in TASKS or not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", spec.get("model", "")) or not re.fullmatch(r"[a-f0-9]{40}", spec.get("revision", "")):
        raise ValueError("Invalid pipeline specification")
    SPEC = spec


def prepare(data):
    from huggingface_hub import snapshot_download
    snapshot_download(SPEC["model"], revision=SPEC["revision"], allow_patterns=PATTERNS + (["model*.safetensors", "pytorch_model*.safetensors"] if SPEC["weights"] == "safetensors" else ["pytorch_model*.bin"]), ignore_patterns=["*/*"])


def create(data):
    import gradio as gr
    import torch
    from huggingface_hub import snapshot_download
    from transformers import AutoTokenizer, AutoModelForSeq2SeqLM, pipeline
    torch.set_num_threads(4)
    device = "cuda" if accelerator.enabled() and torch.cuda.is_available() else "cpu"
    path = snapshot_download(SPEC["model"], revision=SPEC["revision"], allow_patterns=PATTERNS + (["model*.safetensors", "pytorch_model*.safetensors"] if SPEC["weights"] == "safetensors" else ["pytorch_model*.bin"]), ignore_patterns=["*/*"], local_files_only=True)
    task = SPEC["task"]
    generation = task in {"summarization", "translation", "text2text-generation"}
    if generation:
        tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True, trust_remote_code=False)
        model = AutoModelForSeq2SeqLM.from_pretrained(path, local_files_only=True, trust_remote_code=False, use_safetensors=SPEC["weights"] == "safetensors", weights_only=True).eval().to(device)
        def run(text):
            prompt = "summarize: " + text if task == "summarization" and model.config.model_type in {"t5", "mt5"} else text
            inputs = tokenizer(prompt, return_tensors="pt", truncation=True, max_length=512).to(device)
            with torch.inference_mode():
                output = model.generate(**inputs, max_new_tokens=96)
            return tokenizer.decode(output[0], skip_special_tokens=True)
    else:
        runner = pipeline(task, model=path, device=0 if device == "cuda" else -1, trust_remote_code=False, model_kwargs={"use_safetensors": SPEC["weights"] == "safetensors", "weights_only": True})
        def run(value):
            if task == "text-generation":
                return runner(value, max_new_tokens=80, do_sample=False, return_full_text=False, pad_token_id=runner.tokenizer.eos_token_id)[0]["generated_text"]
            if task in {"text-classification", "fill-mask"}:
                if task == "fill-mask":
                    value = value.replace("[MASK]", runner.tokenizer.mask_token or "[MASK]")
                return runner(value, truncation=True, max_length=512) if task == "text-classification" else runner(value)
            return runner(value)
    def predict(text, question=None):
        if task == "image-classification":
            if text is None or text.width * text.height > 16_000_000:
                raise gr.Error("Upload an image up to 16 megapixels.")
        else:
            if not isinstance(text, str) or not text.strip() or len(text) > 4000:
                raise gr.Error("Enter between 1 and 4,000 characters.")
            text = text.strip()
        if task == "question-answering":
            if not isinstance(question, str) or not question.strip() or len(question) > 500:
                raise gr.Error("Enter a question up to 500 characters.")
            return run({"context": text, "question": question})
        return run(text)
    # Warm up the exact local inference path before health can become ready.
    if task == "image-classification":
        from PIL import Image
        predict(Image.new("RGB", (64, 64), "red"))
    elif task == "question-answering":
        predict("The store is named AIAS.", "What is the store named?")
    else:
        predict("The weather is [MASK] today." if task == "fill-mask" else "This is a wonderful application.")
    with gr.Blocks(title=SPEC.get("title", task), delete_cache=(300, 3600)) as demo:
        # Titles and descriptions come from Hub metadata; render as text, not HTML.
        gr.Textbox(value=SPEC.get("title", task), show_label=False, interactive=False, container=False)
        gr.Markdown("Local Transformers application. Model: `" + SPEC["model"] + "`.")
        if task == "image-classification":
            source = gr.Image(label="Image", type="pil", image_mode="RGB")
        else:
            source = gr.Textbox(label="Text", lines=5, max_length=4000, placeholder="The weather is [MASK] today." if task == "fill-mask" else "Enter text")
        inputs = [source]
        if task == "question-answering":
            inputs.append(gr.Textbox(label="Question", max_length=500))
        button = gr.Button("Run", variant="primary")
        output = gr.Textbox(label="Result", lines=8) if generation or task == "text-generation" else gr.JSON(label="Result")
        button.click(predict, inputs, output, api_name="predict")
    return demo
