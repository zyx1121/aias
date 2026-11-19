"""Exercise both local Space packages, cached restarts, and concurrent inference."""
import concurrent.futures
import io
import json
import os
import secrets
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from PIL import Image

IMAGE = sys.argv[1]
PREFIX = "aias-app-check-" + secrets.token_hex(4)
TOKEN = secrets.token_hex(32)
# The product limit is 4 CPUs per app. A runner with fewer CPUs rejects "--cpus 4".
CPUS = str(min(4, os.cpu_count() or 1))
created = []
volumes = []


def docker(*args, input=None):
    return subprocess.check_output(["docker", *args], input=input, text=True).strip()


def request(base, path, data=None, content_type="application/json", authorized=True):
    headers = {"Content-Type": content_type}
    if authorized:
        headers["x-aias-worker"] = TOKEN
    payload = json.dumps(data).encode() if isinstance(data, dict) else data
    req = urllib.request.Request(base + path, payload, headers)
    return urllib.request.urlopen(req, timeout=180)


def call(base, name, data):
    event = json.load(request(base, "/gradio_api/call/" + name, {"data": data}))["event_id"]
    reply = request(base, "/gradio_api/call/" + name + "/" + event).read().decode()
    for block in reply.split("\n\n"):
        if "event: complete" in block:
            return json.loads(next(line[6:] for line in block.splitlines() if line.startswith("data: ")))
    raise AssertionError("Inference did not complete: " + reply[:300])


def predict(worker, base):
    if worker == "magicprompt":
        result = call(base, "generate", ["A quiet forest at sunrise"])
        assert isinstance(result[0], str) and len(result[0]) > 100
        return {"worker": worker, "characters": len(result[0])}
    source = urllib.request.urlopen("https://huggingface.co/spaces/skytnt/anime-remove-background/resolve/0ee865394df7f9e5500a67974839f213669fc206/examples/01.jpg", timeout=45).read()
    boundary = "aias" + secrets.token_hex(12)
    payload = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"example.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n").encode() + source + f"\r\n--{boundary}--\r\n".encode()
    uploaded = json.load(request(base, "/gradio_api/upload", payload, "multipart/form-data; boundary=" + boundary))
    result = call(base, "remove_background", [{"path": uploaded[0], "orig_name": "example.jpg", "meta": {"_type": "gradio.FileData"}}])
    path = urllib.parse.urlparse(result[1]["url"]).path
    image = Image.open(io.BytesIO(request(base, path).read()))
    assert image.size == (512, 714) and image.mode == "RGBA"
    low, high = image.getchannel("A").getextrema()
    assert low == 0 and high > 200
    return {"worker": worker, "size": image.size, "alpha": [low, high]}


try:
    for worker in ["magicprompt", "anime"]:
        volume = PREFIX + "-" + worker
        volumes.append(volume)
        docker("volume", "create", volume)
        container = PREFIX + "-prepare-" + worker
        created.append(container)
        docker("run", "--rm", "--name", container, "--memory", "4g", "--cpus", CPUS, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=256m", "--mount", "type=volume,src=" + volume + ",dst=/data", IMAGE, "prepare", worker, "--data", "/data")
    for round_number in range(2):
        endpoints = {}
        for worker in ["magicprompt", "anime"]:
            name = PREFIX + "-" + worker
            created.append(name)
            docker("run", "--detach", "--name", name, "--memory", "4g", "--memory-swap", "4g", "--cpus", CPUS, "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=256m", "--mount", "type=volume,src=" + name + ",dst=/data", "--publish", "127.0.0.1::7860", "--env-file", "/dev/stdin", IMAGE, "serve", worker, "--data", "/data", "--port", "7860", input="AIAS_WORKER_SECRET=" + TOKEN + "\n")
            info = json.loads(docker("inspect", name))[0]
            assert info["HostConfig"]["ReadonlyRootfs"] and info["HostConfig"]["Memory"] == 4 * 1024 ** 3
            assert info["NetworkSettings"]["Ports"]["7860/tcp"][0]["HostIp"] == "127.0.0.1"
            base = "http://127.0.0.1:" + info["NetworkSettings"]["Ports"]["7860/tcp"][0]["HostPort"]
            for _ in range(120):
                try:
                    if json.load(request(base, "/health"))["ready"]:
                        break
                except (OSError, ValueError):
                    time.sleep(1)
            else:
                print(docker("logs", "--tail", "30", name))
                raise AssertionError(worker + " readiness failed")
            try:
                request(base, "/health", authorized=False)
                raise AssertionError("Unauthenticated worker access succeeded")
            except urllib.error.HTTPError as error:
                assert error.code == 401
            endpoints[worker] = base
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(predict, worker, base) for worker, base in endpoints.items()]
            print(json.dumps({"round": round_number + 1, "results": [future.result() for future in futures]}), flush=True)
        for worker in endpoints:
            docker("rm", "--force", PREFIX + "-" + worker)
finally:
    for name in created:
        subprocess.run(["docker", "rm", "--force", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for volume in volumes:
        subprocess.run(["docker", "volume", "rm", volume], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
