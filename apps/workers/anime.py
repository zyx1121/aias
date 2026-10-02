# SPDX-License-Identifier: Apache-2.0
# Adapted from skytnt/anime-remove-background, revision in NOTICE.md.
from huggingface_hub import hf_hub_download

REPO = "skytnt/anime-seg"
REVISION = "493cb60893f47441b26ec4fb9a306bce9e342982"


def prepare(data):
    hf_hub_download(REPO, "isnetis.onnx", revision=REVISION)


def create(data):
    import cv2
    import gradio as gr
    import numpy as np
    import onnxruntime as rt
    options = rt.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    model = rt.InferenceSession(hf_hub_download(REPO, "isnetis.onnx", revision=REVISION, local_files_only=True), sess_options=options, providers=["CPUExecutionProvider"])
    def remove(image):
        if image is None or image.ndim != 3 or image.shape[2] != 3 or image.shape[0] * image.shape[1] > 16_000_000:
            raise gr.Error("Upload an RGB image up to 16 megapixels.")
        size = 1024
        h0, w0 = image.shape[:2]
        h, w = (size, max(1, int(size * w0 / h0))) if h0 > w0 else (max(1, int(size * h0 / w0)), size)
        ph, pw = size - h, size - w
        inputs = np.zeros([size, size, 3], dtype=np.float32)
        inputs[ph // 2:ph // 2 + h, pw // 2:pw // 2 + w] = cv2.resize(image.astype(np.float32) / 255, (w, h))
        mask = model.run(None, {"img": inputs.transpose((2, 0, 1))[None]})[0][0].transpose((1, 2, 0))
        mask = cv2.resize(mask[ph // 2:ph // 2 + h, pw // 2:pw // 2 + w], (w0, h0))
        alpha = (np.clip(mask, 0, 1) * 255).astype(np.uint8)
        return np.repeat(alpha[:, :, None], 3, axis=2), np.dstack([image, alpha])
    remove(np.zeros([32, 32, 3], dtype=np.uint8))
    with gr.Blocks(title="Anime Remove Background", delete_cache=(300, 3600)) as demo:
        gr.Markdown("# Anime Remove Background\nRemove illustration backgrounds and download a transparent PNG. Runs locally on CPU.\n\nBased on [SkyTNT's Space](https://huggingface.co/spaces/skytnt/anime-remove-background), Apache-2.0 license.")
        source = gr.Image(label="Input image", type="numpy", image_mode="RGB")
        button = gr.Button("Remove background", variant="primary")
        with gr.Row():
            mask = gr.Image(label="Mask", format="png")
            result = gr.Image(label="Result", image_mode="RGBA", format="png")
        button.click(remove, source, [mask, result], api_name="remove_background")
    return demo
