"""The only path between the store and one application container.

The application sits on an internal Docker network with no route out. This
relay joins that network and the default bridge, and copies TCP bytes from the
published port to the application. It never reads or changes that traffic.

For an application made in the store, the door also answers on the internal
network as `store:8080`. It accepts only chat completions, one at a time,
and forwards them to the store's model with a key the application never sees.
"""
import argparse
import asyncio
import http.server
import json
import os
import threading
import urllib.error
import urllib.request

MAX_BODY = 1_000_000
MAX_TOKENS = 1024


def model_server(listen: int):
    url, key, model = os.environ["AIAS_MODEL_URL"], os.environ.pop("AIAS_MODEL_KEY", ""), os.environ["AIAS_MODEL_NAME"]
    extra = json.loads(os.environ.get("AIAS_MODEL_EXTRA") or "{}")
    busy = threading.Semaphore(1)

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def fail(self, code, message):
            body = json.dumps({"error": {"message": message}}).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            print("model", code, message, flush=True)

        def do_GET(self):
            self.fail(404, "not found")

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.fail(404, "not found")
            length = int(self.headers.get("content-length") or 0)
            if length <= 0 or length > MAX_BODY:
                return self.fail(413, "request too large")
            try:
                request = json.loads(self.rfile.read(length))
                messages = [{"role": m["role"], "content": str(m["content"])} for m in request["messages"] if m.get("role") in ("system", "user", "assistant")]
                tokens = min(int(request.get("max_tokens") or MAX_TOKENS), MAX_TOKENS)
            except (ValueError, KeyError, TypeError):
                return self.fail(400, "messages are required")
            if not messages:
                return self.fail(400, "messages are required")
            if not busy.acquire(blocking=False):
                return self.fail(429, "this application already has a request")
            try:
                body = json.dumps({**extra, "model": model, "messages": messages, "stream": True, "max_tokens": tokens}).encode()
                headers = {"content-type": "application/json"}
                if key:
                    headers["authorization"] = "Bearer " + key
                try:
                    upstream = urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=180)
                except urllib.error.HTTPError as error:
                    return self.fail(503 if error.code in (404, 409, 503) else 502, "model %d" % error.code)
                except OSError:
                    return self.fail(503, "model unreachable")
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.end_headers()
                with upstream:
                    for line in upstream:
                        self.wfile.write(line)
                        self.wfile.flush()
                print("model 200", flush=True)
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                busy.release()

    server = http.server.ThreadingHTTPServer(("0.0.0.0", listen), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()


async def pipe(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError):
        pass
    finally:
        writer.close()


async def main(listen: int, host: str, port: int):
    async def accept(client_reader, client_writer):
        try:
            app_reader, app_writer = await asyncio.wait_for(asyncio.open_connection(host, port), 5)
        except (OSError, asyncio.TimeoutError):
            client_writer.close()
            return
        await asyncio.gather(pipe(client_reader, app_writer), pipe(app_reader, client_writer))

    server = await asyncio.start_server(accept, "0.0.0.0", listen)
    async with server:
        await server.serve_forever()


# Preparation of an original Space may reach only these hosts: the Hub for its source and
# weights, and the package indexes for its requirements. Everything else is refused and logged.
ALLOWED = ("huggingface.co", ".huggingface.co", ".hf.co", "pypi.org", "files.pythonhosted.org", "download.pytorch.org", "download-r2.pytorch.org")


def allowed(host: str) -> bool:
    host = host.lower().rstrip(".")
    return any(host == rule or (rule.startswith(".") and host.endswith(rule)) for rule in ALLOWED)


async def proxy(listen: int):
    async def accept(reader, writer):
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10)
            method, target, _ = head.split(b"\r\n", 1)[0].decode("latin-1").split(" ", 2)
            host, _, port = target.rpartition(":")
            if method != "CONNECT" or port != "443" or not allowed(host):
                print("proxy refused", method, target, flush=True)
                writer.write(b"HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n")
                await writer.drain()
                writer.close()
                return
            upstream_reader, upstream_writer = await asyncio.wait_for(asyncio.open_connection(host, 443), 10)
        except (OSError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            writer.close()
            return
        print("proxy allowed", host, flush=True)
        writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        await writer.drain()
        await asyncio.gather(pipe(reader, upstream_writer), pipe(upstream_reader, writer))

    server = await asyncio.start_server(accept, "0.0.0.0", listen)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen", type=int, default=0)
    parser.add_argument("--target", help="host:port of the application")
    parser.add_argument("--proxy", type=int, default=0, help="serve the preparation proxy on this port")
    parser.add_argument("--model-listen", type=int, default=0, help="serve the store's model on this port")
    args = parser.parse_args()
    if args.model_listen:
        model_server(args.model_listen)
    if args.proxy:
        asyncio.run(proxy(args.proxy))
    else:
        host, port = args.target.rsplit(":", 1)
        asyncio.run(main(args.listen, host, int(port)))
