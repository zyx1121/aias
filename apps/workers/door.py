"""The only path between the store and one application container.

The application sits on an internal Docker network with no route out. This
relay joins that network and the default bridge, and copies TCP bytes from the
published port to the application. It never reads or changes the traffic.
"""
import argparse
import asyncio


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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen", type=int, required=True)
    parser.add_argument("--target", required=True, help="host:port of the application")
    args = parser.parse_args()
    host, port = args.target.rsplit(":", 1)
    asyncio.run(main(args.listen, host, int(port)))
