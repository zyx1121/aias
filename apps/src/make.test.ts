import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "./engine.js";
import { startServer } from "./server.js";
import { getRecipe } from "./catalog.js";
import { clean, title } from "./writer.js";

const read = async (request: IncomingMessage) => { let text = ""; for await (const chunk of request) text += chunk; return text; };
async function listen(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object"); return {server, port: address.port};
}

test("writer output is cleaned and titled", () => {
  assert.equal(clean("```python\n# title: 分帳\nimport gradio\n```"), "# title: 分帳\nimport gradio\n");
  assert.equal(title("# title: 分帳\nx = 1\n"), "分帳");
  assert.equal(title("x = 1\n"), "新應用");
});

test("make writes, repairs once, stores and starts an app; a second request changes the same app", {skip: process.platform === "win32", timeout: 30000}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aias-make-test-"));
  const writes: {messages: {role: string; content: string}[]}[] = [];
  const writer = await listen(async (request, response) => {
    const body = JSON.parse(await read(request)); writes.push(body);
    assert.equal(request.headers.authorization, "Bearer writer-key");
    const version = writes.length;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({choices: [{message: {content: "```python\n# title: 測試應用\nimport gradio as gr\nVERSION = " + version + "\n```"}}]}));
  });
  const upstream = await listen((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/session") return response.end(JSON.stringify({authenticated: true}));
    if (request.url === "/api/v1/status") return response.end(JSON.stringify({gpu: {backend: "cuda"}, deployments: []}));
    response.statusCode = 404; response.end("{}");
  });
  const checked: string[] = []; const prepared: string[] = [];
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {},
    prepare: async recipe => { prepared.push(recipe.source ?? ""); },
    start: async (_recipe, secret) => ({port: 1, secret, active: 0}),
    ready: async () => true, stop: async () => {}, uninstall: async () => {},
    check: async source => { checked.push(source); return checked.length === 1 ? "NameError: name 'x' is not defined" : ""; },
  };
  // The key comes from a file, as on a Windows service with no environment of its own.
  writeFileSync(join(root, "writer.key"), "writer-key\n");
  const gateway = await listen(() => {}); gateway.server.close();
  const service = await startServer({port: gateway.port, domain: "", upstreamPort: upstream.port, state: join(root, "state"), root, image: "aias-apps:development",
    writer: {kind: "openai", url: `http://127.0.0.1:${writer.port}/v1/chat/completions`, model: "writer", keyFile: join(root, "writer.key")}}, engine, () => ({total: 65536, free: 65536}));
  try {
    const post = (body: unknown) => fetch(`http://127.0.0.1:${gateway.port}/api/v1/make`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const first = await post({prompt: "做一個測試應用"});
    assert.equal(first.status, 200);
    const made = await first.json() as {id: string; title: string};
    assert.match(made.id, /^made-[a-f0-9]{8}$/); assert.equal(made.title, "測試應用");
    assert.equal(writes.length, 2, "one repair round after a failed check");
    assert.match(writes[1]!.messages.at(-1)!.content, /NameError/);
    assert.equal(writes[0]!.messages[0]!.role, "system");
    assert.match(getRecipe(made.id)!.source!, /VERSION = 2/);
    assert.ok(existsSync(join(root, "state", "made", `${made.id}.json`)));
    for (let i = 0; i < 100 && service.manager.entries.get(made.id)?.phase !== "ready"; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(service.manager.entries.get(made.id)?.phase, "ready");
    const listed = (await (await fetch(`http://127.0.0.1:${gateway.port}/api/v1/apps`)).json() as {applications: Record<string, unknown>[]}).applications.find(row => row.id === made.id)!;
    assert.equal(listed.made, true); assert.equal(listed.source, undefined);

    const second = await post({prompt: "改成藍色", id: made.id});
    assert.equal((await second.json() as {id: string}).id, made.id);
    assert.match(writes[2]!.messages.map(row => row.content).join("\n"), /做一個測試應用[\s\S]*VERSION = 2[\s\S]*改成藍色/);
    const history = await (await fetch(`http://127.0.0.1:${gateway.port}/api/v1/make/${made.id}`)).json() as {requests: string[]};
    assert.deepEqual(history.requests, ["做一個測試應用", "改成藍色"]);
    for (let i = 0; i < 100 && prepared.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(prepared.at(-1)!, /VERSION = 3/, "a changed source is prepared again");

    assert.equal((await post({prompt: "x", id: "magicprompt"})).status, 409);
    assert.equal((await post({prompt: ""})).status, 409);
    await fetch(`http://127.0.0.1:${gateway.port}/api/v1/apps/${made.id}/uninstall`, {method: "POST", body: "{}"});
    assert.equal(getRecipe(made.id), undefined);
    assert.ok(!existsSync(join(root, "state", "made", `${made.id}.json`)));
  } finally {
    await service.close(); writer.server.close(); upstream.server.close(); rmSync(root, {recursive: true, force: true});
  }
});

test("make keeps the saved app and reports a start failure instead of failing", {skip: process.platform === "win32", timeout: 30000}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aias-make-test-"));
  const writer = await listen(async (request, response) => {
    await read(request);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({choices: [{message: {content: "```python\n# title: 測試應用\nimport gradio as gr\n```"}}]}));
  });
  const upstream = await listen((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/session") return response.end(JSON.stringify({authenticated: true}));
    if (request.url === "/api/v1/status") return response.end(JSON.stringify({gpu: {backend: "cuda"}, deployments: []}));
    response.statusCode = 404; response.end("{}");
  });
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret) => ({port: 1, secret, active: 0}),
    ready: async () => true, stop: async () => {}, uninstall: async () => {}, check: async () => "",
  };
  writeFileSync(join(root, "writer.key"), "writer-key\n");
  const gateway = await listen(() => {}); gateway.server.close();
  // Almost no free memory: manager.start refuses after the recipe is saved.
  const service = await startServer({port: gateway.port, domain: "", upstreamPort: upstream.port, state: join(root, "state"), root, image: "aias-apps:development",
    writer: {kind: "openai", url: `http://127.0.0.1:${writer.port}/v1/chat/completions`, model: "writer", keyFile: join(root, "writer.key")}}, engine, () => ({total: 65536, free: 100}));
  try {
    const response = await fetch(`http://127.0.0.1:${gateway.port}/api/v1/make`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({prompt: "做一個測試應用"})});
    assert.equal(response.status, 200);
    const made = await response.json() as {id: string; startError?: string};
    assert.match(made.id, /^made-[a-f0-9]{8}$/); assert.match(made.startError ?? "", /記憶體不足/);
    assert.ok(getRecipe(made.id));
  } finally {
    await service.close(); writer.server.close(); upstream.server.close(); rmSync(root, {recursive: true, force: true});
  }
});
