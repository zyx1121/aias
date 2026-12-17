"""Refuse a picture an app cannot finish, at once and in a sentence.

An app has a fixed memory limit. A picture past it does not fail: the kernel
reclaims memory again and again, and the run crawls for minutes. Measured with
the image upscaler under the store's 4 GiB limit: 12 MP fits on CPU, a 24.5 MP
phone photo fits on GPU and thrashes on CPU. The cap is checked from the file's
header, before the picture is decoded.
"""
GPU_LIMIT = 25_000_000
CPU_LIMIT = 12_500_000


def install(gpu: bool):
    import gradio as gr
    from PIL import Image

    limit = GPU_LIMIT if gpu else CPU_LIMIT
    original = gr.components.Image.preprocess

    def preprocess(self, payload):
        path = getattr(payload, "path", None)
        if path:
            try:
                with Image.open(path) as picture:
                    width, height = picture.size
            except Exception:
                width = height = 0
            if width * height > limit:
                raise gr.Error(f"這張圖有 {width * height / 1e6:.0f} MP，這個應用一次最多處理 {limit / 1e6:.0f} MP。請縮小後再上傳。")
        return original(self, payload)

    gr.components.Image.preprocess = preprocess
