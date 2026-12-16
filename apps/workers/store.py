"""The store's AI model, for applications made in the store.

The application never sees which model answers or any key. Requests go to the
store's door on this application's internal network.
"""
import json
import os
import urllib.error
import urllib.request

_URL = os.environ.get("AIAS_STORE_URL", "http://store:8080") + "/v1/chat/completions"
_ERRORS = {429: "模型正在處理這個應用的上一個問題，請稍後再試。", 503: "模型還沒啟動，請回商店啟動聊天模型。"}


def stream(prompt, system=""):
    """Yield the whole answer so far, again and again, until it is complete."""
    messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": str(prompt)}]
    request = urllib.request.Request(_URL, json.dumps({"messages": messages, "stream": True}).encode(), {"content-type": "application/json"})
    try:
        response = urllib.request.urlopen(request, timeout=180)
    except urllib.error.HTTPError as error:
        raise RuntimeError(_ERRORS.get(error.code, "模型沒有回應，請再試一次。")) from None
    except OSError:
        raise RuntimeError("模型沒有回應，請再試一次。") from None
    text = ""
    with response:
        for raw in response:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:") or line == "data: [DONE]":
                continue
            try:
                choice = (json.loads(line[5:]).get("choices") or [{}])[0]
            except ValueError:
                continue
            text += (choice.get("delta") or {}).get("content") or ""
            yield text


def ask(prompt, system=""):
    """Return the complete answer as text."""
    answer = ""
    for answer in stream(prompt, system):
        pass
    return answer
