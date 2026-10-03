"""Read-only AST inspection. Space source is data and is never imported or executed."""
import ast
import json
import re
import sys

TASKS = {"sentiment-analysis": "text-classification", "text-classification": "text-classification", "fill-mask": "fill-mask", "question-answering": "question-answering", "image-classification": "image-classification", "text-generation": "text-generation", "summarization": "summarization", "translation": "translation", "text2text-generation": "text2text-generation"}
IMPORTS = {"gradio", "transformers", "torch", "numpy", "PIL", "os", "json", "re", "math", "typing", "collections", "functools", "warnings", "time", "random", "string"}
PACKAGES = {"gradio", "transformers", "torch", "numpy", "pillow", "safetensors", "tokenizers", "sentencepiece", "protobuf", "accelerate", "httpx", "requests", "huggingface-hub", "scipy", "ftfy"}


def analyze(sources):
    python = {name: text for name, text in sources.items() if name.endswith(".py")}
    if not python or len(python) > 5:
        return {"reason": "custom_environment"}
    nodes = []
    constants = {}
    aliases = {}
    for name, text in python.items():
        try:
            tree = ast.parse(text)
        except (SyntaxError, RecursionError):
            return {"reason": "source_unrecognized"}
        for node in ast.walk(tree):
            nodes.append(node)
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                modules = [node.module or ""] if isinstance(node, ast.ImportFrom) else [a.name for a in node.names]
                if any(module.split(".")[0] in {"spaces", "openai", "anthropic", "replicate", "requests", "httpx", "urllib", "gradio_client"} for module in modules):
                    return {"reason": "remote_service"}
                if any(module.split(".")[0] not in IMPORTS for module in modules):
                    return {"reason": "custom_environment"}
                for alias in node.names:
                    aliases[alias.asname or alias.name] = (node.module + "." if isinstance(node, ast.ImportFrom) and node.module else "") + alias.name
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Constant):
                key = node.targets[0].id
                value = node.value.value
                if key in constants and constants[key] != value:
                    return {"reason": "dynamic_configuration"}
                constants[key] = value
    def name(node):
        if isinstance(node, ast.Name):
            return aliases.get(node.id, node.id)
        if isinstance(node, ast.Attribute):
            return name(node.value) + "." + node.attr
        return ""
    def literal(node):
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant) and isinstance(node.operand.value, (int, float)):
            return -node.operand.value
        if isinstance(node, ast.Name):
            return constants.get(node.id)
        return None
    calls = []
    for node in nodes:
        if isinstance(node, ast.Attribute) and node.attr in {"environ", "getenv"}:
            return {"reason": "environment_variables"}
        if isinstance(node, ast.Call):
            fn = name(node.func)
            if any(part in fn.lower() for part in ["inferenceclient", "inferenceapi", "subprocess", "system", "popen", "getenv"]):
                return {"reason": "remote_or_system_service"}
            if fn in {"eval", "exec", "__import__", "compile", "getattr", "setattr"}:
                return {"reason": "dynamic_configuration"}
            if fn.startswith("gradio.") and fn.endswith("load"):
                return {"reason": "remote_service"}
            if fn.endswith(".cuda") or fn.endswith(".half") or any(isinstance(arg, ast.Constant) and isinstance(arg.value, str) and re.match(r"^(cuda|mps|xpu)(:|$)", arg.value) for arg in node.args):
                return {"reason": "gpu_required"}
            if fn in {"transformers.pipeline"}:
                kwargs = {arg.arg: arg.value for arg in node.keywords}
                if None in kwargs:
                    return {"reason": "dynamic_configuration"}
                task = literal(kwargs.get("task", node.args[0] if node.args else None))
                model = literal(kwargs.get("model", node.args[1] if len(node.args) > 1 else None))
                device = literal(kwargs.get("device"))
                if "device" in kwargs and device not in (-1, "cpu"):
                    return {"reason": "gpu_required"}
                if any(key in kwargs for key in {"src_lang", "tgt_lang", "device_map", "torch_dtype", "model_kwargs"}):
                    return {"reason": "custom_pipeline_configuration"}
                if "token" in kwargs or "use_auth_token" in kwargs:
                    return {"reason": "credentials"}
                if "trust_remote_code" in kwargs and literal(kwargs["trust_remote_code"]) is not False:
                    return {"reason": "custom_environment"}
                if not isinstance(task, str) or not isinstance(model, str):
                    return {"reason": "dynamic_configuration"}
                task = "translation" if task.startswith("translation_") else task
                if task not in TASKS:
                    return {"reason": "unsupported_task"}
                if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", model):
                    return {"reason": "model_not_explicit"}
                if "tokenizer" in kwargs and literal(kwargs["tokenizer"]) not in (None, model):
                    return {"reason": "custom_tokenizer"}
                calls.append({"task": TASKS[task], "model": model})
    for filename, text in sources.items():
        if filename.endswith("requirements.txt"):
            for line in text.splitlines():
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                package = re.split(r"[<>=!~;\[\s]", line, 1)[0].lower().replace("_", "-")
                if package not in PACKAGES:
                    return {"reason": "custom_dependencies"}
    unique = {json.dumps(call, sort_keys=True): call for call in calls}
    if len(unique) != 1:
        return {"reason": "shared_pipeline_not_found"}
    return {"pipeline": next(iter(unique.values()))}


if __name__ == "__main__":
    data = json.load(sys.stdin)
    print(json.dumps(analyze(data)))
