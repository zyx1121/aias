"""The only path between the store and one application container.

The application sits on an internal Docker network with no route out. This
relay joins that network and the default bridge, and copies TCP bytes from the
published port to the application. It never reads or changes that traffic.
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
    args = parser.parse_args()
    if args.proxy:
        asyncio.run(proxy(args.proxy))
    else:
        host, port = args.target.rsplit(":", 1)
        asyncio.run(main(args.listen, host, int(port)))
