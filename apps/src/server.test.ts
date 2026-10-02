import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, Runtime } from "./engine.js";
import { startServer } from "./server.js";

async function port() {
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  await new Promise<void>(resolve => server.close(() => resolve())); return address.port;
}

test("real gateway isolates apps, preserves model proxying, and survives a cached restart", {skip: process.platform === "win32", timeout: 30000}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aias-apps-test-"));
  const state = join(root, "state"); mkdirSync(join(root, "workers"), {recursive: true});
  mkdirSync(state, {recursive: true});
  writeFileSync(join(state, "applications.json"), JSON.stringify([{id: "magicprompt", installed: true, desired: false, version: "2", phase: "stopped"}]));
  const workers = new Map<string, ReturnType<typeof createServer>>();
  const engine: Engine = {
    memoryBudget: async () => 65536,
    ensure: async () => {}, prepare: async () => {},
    start: async (recipe, secret) => {
      const worker = createServer((request, response) => {
        response.setHeader("set-cookie", "evil=1; Domain=.test");
        response.end(JSON.stringify({ready: request.headers["x-aias-worker"] === secret, cookie: request.headers.cookie ?? null, authorization: request.headers.authorization ?? null}));
      });
      await new Promise<void>(resolve => worker.listen(0, "127.0.0.1", resolve));
      const address = worker.address(); assert.ok(address && typeof address === "object"); workers.set(recipe.id, worker);
      return {port: address.port, secret, active: 0};
    },
    ready: async (_id: string, runtime: Runtime) => (await fetch(`http://127.0.0.1:${runtime.port}/health`, {headers: {"x-aias-worker": runtime.secret}})).ok,
    stop: async id => { const worker = workers.get(id); if (worker) { await new Promise<void>(resolve => worker.close(() => resolve())); workers.delete(id); } },
    uninstall: async () => {},
  };
  const upstreamPort = await port(); const gatewayPort = await port();
  const upstream = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/session") {
      if (request.method === "POST") response.setHeader("set-cookie", "aias-session=owner; Path=/; HttpOnly");
      response.end(JSON.stringify({authenticated: request.method === "POST" || request.headers.cookie === "aias-session=owner"}));
    } else if (request.url === "/api/v1/status") {
      if (request.headers.cookie !== "aias-session=owner") response.statusCode = 401;
      response.end(JSON.stringify({deployments: []}));
    } else response.end(JSON.stringify({modelProxy: true, host: request.headers.host}));
  });
  await new Promise<void>(resolve => upstream.listen(upstreamPort, "127.0.0.1", resolve));
  const service = await startServer({root, state, image: "aias-apps:development", domain: "node.example.test", upstreamPort, port: gatewayPort}, engine, () => ({total: 65536, free: 65536}));
  const endpoint = `http://127.0.0.1:${gatewayPort}`;
  const get = (path: string, host = "node.example.test", cookie = "aias-session=owner", method = "GET", extra: Record<string,string> = {}) => new Promise<Response>((resolve, reject) => {
    const request = httpRequest(endpoint + path, {method, headers: {host, cookie, ...extra}}, response => {
      const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), {status: response.statusCode, headers: response.headers as Record<string,string>})));
    }); request.on("error", reject); request.end(method === "POST" ? "{}" : undefined);
  });
  try {
    assert.equal((await get("/api/v1/apps", "node.example.test", "")).status, 401);
    assert.equal((await get("/api/v1/apps", "evil.test")).status, 421);
    assert.equal((await get("/api/v1/apps", "node.example.test", "aias-session=owner", "GET", {origin: "https://evil.test"})).status, 403);
    const proxy = await (await get("/v1/models", "qwen3.node.example.test")).json() as {host: string};
    assert.equal(proxy.host, "qwen3.node.example.test");
    const started = await get("/api/v1/apps/magicprompt/start", undefined, undefined, "POST");
    assert.equal(started.status, 202, await started.text());
    for (let i = 0; i < 50 && service.manager.entries.get("magicprompt")?.phase !== "ready"; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(service.manager.entries.get("magicprompt")?.phase, "ready");
    assert.equal((await get("/", "app-magicprompt.node.example.test", "")).status, 401);
    const launch = await (await get("/api/v1/apps/magicprompt/launch", undefined, undefined, "POST")).json() as {url: string};
    const path = new URL(launch.url).pathname + new URL(launch.url).search;
    const redirection = await get(path, "app-magicprompt.node.example.test", "");
    assert.equal(redirection.status, 303);
    assert.match(redirection.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict;.*Secure/);
    const appCookie = redirection.headers.get("set-cookie")!.split(";")[0]!;
    assert.equal((await get(path, "app-magicprompt.node.example.test", "")).status, 401);
    const app = await get("/", "app-magicprompt.node.example.test", appCookie, "GET", {authorization: "Bearer never-forward"});
    assert.equal(app.headers.get("set-cookie"), null);
    assert.deepEqual(await app.json(), {ready: true, cookie: null, authorization: null});
    await service.manager.stop("magicprompt");
    assert.equal(service.manager.running.size, 0);
    assert.equal((await get("/", "app-magicprompt.node.example.test", appCookie)).status, 503);
    await service.manager.start("magicprompt");
    for (let i = 0; i < 50 && service.manager.entries.get("magicprompt")?.phase !== "ready"; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(service.manager.entries.get("magicprompt")?.phase, "ready");
    await service.manager.stop("magicprompt", true);
    assert.equal(service.manager.entries.has("magicprompt"), false);
  } finally {
    await service.close(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    rmSync(root, {recursive: true, force: true});
  }
});
