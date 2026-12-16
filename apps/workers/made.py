"""Run an application that the store's writer model made from a person's words.

The source arrives on standard input during preparation and is kept in the
application's own volume. It runs inside the application's internal network,
so its only way out is the store's model endpoint behind the door.
"""
import sys
from pathlib import Path

import gradio as gr


def prepare(data: Path):
    source = sys.stdin.read()
    if not source.strip() or len(source) > 200_000:
        raise SystemExit("The application source is empty or too large.")
    compile(source, "app.py", "exec")
    (data / "app.py").write_text(source, encoding="utf-8")


def load(source: str):
    """Execute the source with launch() disabled and return its gr.Blocks."""
    launch = gr.Blocks.launch
    gr.Blocks.launch = lambda *args, **kwargs: None
    try:
        scope = {"__name__": "made_app"}
        exec(compile(source, "app.py", "exec"), scope)
    finally:
        gr.Blocks.launch = launch
    demo = scope.get("demo")
    if not isinstance(demo, gr.Blocks):
        raise SystemExit("app.py must define `demo` as a gr.Blocks.")
    return demo


def create(data: Path):
    return load((data / "app.py").read_text(encoding="utf-8"))


def check():
    """Build the interface once without serving it; print the error for the writer on failure."""
    load(sys.stdin.read())
    print("ok")
