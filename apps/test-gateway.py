"""Operator-only smoke test against an authenticated, installed application gateway."""
import concurrent.futures
import http.cookiejar
import json
import pathlib
import secrets
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = sys.argv[1].rstrip("/")
OUTPUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else None
IDS = ["magicprompt", "anime-background"]


def client():
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


store = client()


def request(opener, url, data=None, content_type="application/json", headers=None):
    payload = json.dumps(data).encode() if isinstance(data, dict) else data
    req = urllib.request.Request(url, payload, {"Content-Type": content_type, **(headers or {})})
    try:
        return opener.open(req, timeout=240)
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"HTTP {error.code}: {error.read().decode()[:300]}") from None


def api(path, data=None):
    return json.load(request(store, BASE + "/api/v1/" + path, data))


def start(app):
    api("apps/" + app + "/start", {})
    previous = None
    for _ in range(360):
        row = next(row for row in api("apps")["applications"] if row["id"] == app)
        if row["phase"] != previous:
            print(json.dumps({"app": app, "phase": row["phase"], "error": row.get("error")}), flush=True)
            previous = row["phase"]
        if row["phase"] == "ready":
            return
        if row["phase"] == "error":
            raise AssertionError(row.get("error"))
        time.sleep(2)
    raise TimeoutError(app)


def call(opener, base, name, data):
    event = json.load(request(opener, base + "/gradio_api/call/" + name, {"data": data}))["event_id"]
    stream = request(opener, base + "/gradio_api/call/" + name + "/" + event).read().decode()
    for block in stream.split("\n\n"):
        if "event: complete" in block:
            return json.loads(next(line[6:] for line in block.splitlines() if line.startswith("data: ")))
    raise AssertionError("Application stream did not complete: " + stream[:300])


def predict(app, round_number):
    launch = api("apps/" + app + "/launch", {})["url"]
    opener = client()
    page = request(opener, launch)
    base = page.geturl().rstrip("/")
    html = page.read().decode()
    assert "gradio" in html.lower()
    # Exercise a generated JS asset through the same authenticated proxy.
    import re
    asset = re.search(r'<script[^>]+src="([^"]+)"', html)
    assert asset
    assert request(opener, urllib.parse.urljoin(base + "/", asset[1])).status == 200
    config = json.load(request(opener, base + "/config"))
    assert "components" in config
    if app == "magicprompt":
        result = call(opener, base, "generate", ["A quiet forest at sunrise"])
        assert isinstance(result[0], str) and len(result[0]) > 100
        return {"app": app, "characters": len(result[0])}
    source = urllib.request.urlopen("https://huggingface.co/spaces/skytnt/anime-remove-background/resolve/0ee865394df7f9e5500a67974839f213669fc206/examples/01.jpg", timeout=60).read()
    boundary = "aias" + secrets.token_hex(12)
    payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="example.jpg"\r\nContent-Type: image/jpeg\r\n\r\n').encode() + source + f"\r\n--{boundary}--\r\n".encode()
    uploaded = json.load(request(opener, base + "/gradio_api/upload", payload, "multipart/form-data; boundary=" + boundary))
    result = call(opener, base, "remove_background", [{"path": uploaded[0], "orig_name": "example.jpg", "meta": {"_type": "gradio.FileData"}}])
    url = result[1]["url"]
    assert urllib.parse.urlparse(url).netloc == urllib.parse.urlparse(base).netloc, url
    png = request(opener, url).read()
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    width, height, bits, color = struct.unpack(">IIBB", png[16:26])
    assert (width, height, bits, color) == (512, 714, 8, 6)
    if OUTPUT:
        OUTPUT.mkdir(parents=True, exist_ok=True)
        (OUTPUT / f"anime-{round_number}.png").write_bytes(png)
    return {"app": app, "size": [width, height], "rgba": True, "bytes": len(png)}


api("session", {"username": "user", "password": "user"})
initial = api("status")
baseline = sorted(row["alias"] for row in initial["deployments"] if row["phase"] == "ready")
key = api("api-key")["key"]
chat = next((row for row in initial["deployments"] if row["phase"] == "ready" and "chat" in row["capabilities"]), None)


def model_request():
    if not chat:
        return {"model": "no ready chat model"}
    response = request(store, BASE + "/v1/chat/completions", {"model": chat["alias"], "messages": [{"role": "user", "content": "Reply briefly: AIAS is ready."}], "max_tokens": 32, "stream": True}, headers={"Authorization": "Bearer " + key}).read().decode()
    assert "[DONE]" in response
    return {"model": chat["alias"], "stream": True}


for round_number in [1, 2]:
    for app in IDS:
        start(app)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = [executor.submit(predict, app, round_number) for app in IDS]
        futures.append(executor.submit(model_request))
        print(json.dumps({"round": round_number, "results": [future.result() for future in futures]}), flush=True)
    if round_number == 1:
        for app in IDS:
            api("apps/" + app + "/stop", {})
final = sorted(row["alias"] for row in api("status")["deployments"] if row["phase"] == "ready")
assert final == baseline, (baseline, final)
print(json.dumps({"models_preserved": baseline, "applications": "ready"}), flush=True)
