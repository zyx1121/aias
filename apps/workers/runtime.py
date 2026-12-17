"""Reviewed local Space runner. Source versions and licenses are in NOTICE.md."""
import argparse
import os
from pathlib import Path


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["prepare", "serve", "check"])
    parser.add_argument("worker", choices=["magicprompt", "anime", "pipeline", "made", "original"])
    parser.add_argument("--data", required=True)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--spec")
    args = parser.parse_args()
    data = Path(args.data).resolve()
    data.mkdir(parents=True, exist_ok=True)
    os.environ["HF_HOME"] = str(data / "cache")
    os.environ["GRADIO_TEMP_DIR"] = str(data / "output")
    os.environ["GRADIO_ANALYTICS_ENABLED"] = "False"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
    os.environ["OMP_NUM_THREADS"] = "4"
    if args.operation == "serve":
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import accelerator
    accelerator.install()
    module = __import__(args.worker)
    if args.worker in ("pipeline", "original"):
        import json
        module.configure(json.loads(args.spec))
    if args.operation == "check":
        module.check()
    elif args.operation == "prepare":
        module.prepare(data)
    else:
        import hmac
        from fastapi import FastAPI, Request
        from fastapi.responses import JSONResponse
        import gradio as gr
        import uvicorn
        secret = os.environ.pop("AIAS_WORKER_SECRET")
        demo = module.create(data)
        app = FastAPI()
        @app.middleware("http")
        async def authenticate(request: Request, call_next):
            if not hmac.compare_digest(request.headers.get("x-aias-worker", ""), secret):
                return JSONResponse({"error": "unauthorized"}, status_code=401)
            return await call_next(request)
        @app.get("/health")
        def health():
            return {"ready": True, **accelerator.status()}
        import guard
        guard.install(accelerator.enabled())
        demo = demo.queue(max_size=8, default_concurrency_limit=1)
        import kit
        kit.mount_fonts(app)
        # The store's look by default. A Space that brings its own theme or css keeps it; every app stays light.
        own = module.mount_options(data) if hasattr(module, "mount_options") else {}
        look = kit.options()
        options = {**look, **{key: value for key, value in own.items() if value is not None}}
        options["head"] = look["head"] + (own.get("head") or "")
        # Gradio 5 takes theme, css, head and footer_links on Blocks, not at mount time.
        import inspect
        accepted = set(inspect.signature(gr.mount_gradio_app).parameters)
        for key in [key for key in options if key not in accepted]:
            value = options.pop(key)
            if key == "theme" and type(demo.theme) is gr.themes.Default and "theme" not in own:
                demo.theme = value
                demo.theme_css = value._get_theme_css()
                demo.stylesheets = value._stylesheets
            elif key == "css":
                demo.css = (demo.css or "") + "\n" + value
            elif key == "head":
                demo.head = (demo.head or "") + value
        app = gr.mount_gradio_app(app, demo, path="/", max_file_size="16mb", blocked_paths=[str(data / "cache"), str(data / "venv"), str(data / "lock.json")], show_error=False, **options)
        uvicorn.run(app, host="0.0.0.0", port=args.port, access_log=False, log_level="warning")
