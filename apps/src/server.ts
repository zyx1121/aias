import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse, type OutgoingHttpHeaders } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cpuImage, DockerEngine, type Engine } from "./engine.js";
import { AppManager, type ModelState, type Options } from "./manager.js";
import { getRecipe, loadMade, madeID, removeMade, saveMade, type Recipe } from "./catalog.js";
import { title, write, type Message, type Writer } from "./writer.js";
import { AppSessions, cookieValue, routeHost, sameOrigin } from "./security.js";

/**
 * writer: the model that writes made apps; its key is AIAS_WRITER_KEY or the file at writer.keyFile.
 * model: the chat model made apps call; with no url it is the store's own model. Its key is AIAS_MODEL_KEY,
 * the file at model.keyFile, or the store's inference key.
 */
export type Config = {port: number; domain: string; upstreamPort: number; state: string; root: string; distro?: string; image: string; /** false keeps every application on CPU, as does the CPU image. By default an app gets the GPU when the model service runs on an NVIDIA GPU. */ gpu?: boolean;
  writer?: Omit<Writer, "key"> & {keyFile?: string}; model?: {name: string; url?: string; network?: string; extra?: Record<string, unknown>; keyFile?: string}};
/** A key from the environment, else from a file only the service account can read. Read at use, so a rotated file needs no restart. */
const secret = (variable: string, file?: string) => process.env[variable] || (file && existsSync(file) ? readFileSync(file, "utf8").trim() : "") || undefined;
const hop = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
function headers(input: IncomingMessage["headers"], app = false): OutgoingHttpHeaders {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !hop.has(key) && !["x-aias-worker", "x-forwarded-host", "x-forwarded-for", "forwarded"].includes(key) && !(app && ["cookie", "authorization", "set-cookie", "access-control-allow-origin", "access-control-allow-credentials"].includes(key))));
}
export function reply(response: ServerResponse, code: number, value: unknown) {
  response.writeHead(code, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"}); response.end(JSON.stringify(value));
}
async function body(request: IncomingMessage, limit = 16384): Promise<string> {
  const chunks: Buffer[] = []; let length = 0;
  for await (const chunk of request) { length += chunk.length; if (length > limit) throw new Error("請求內容過大。"); chunks.push(chunk); }
  return Buffer.concat(chunks).toString("utf8");
}
export function forward(request: IncomingMessage, response: ServerResponse, port: number, secret?: string, raw?: string): Promise<void> {
  return new Promise(resolve => {
    const outgoing = headers(request.headers, !!secret);
    if (secret) { outgoing["x-aias-worker"] = secret; outgoing.host = request.headers.host; outgoing["x-forwarded-proto"] = request.headers.host?.startsWith("127.0.0.1:") ? "http" : "https"; }
    if (raw !== undefined) outgoing["content-length"] = Buffer.byteLength(raw);
    const upstream = httpRequest({hostname: "127.0.0.1", port, path: request.url, method: request.method, headers: outgoing}, incoming => {
      const output = headers(incoming.headers, !!secret);
      response.writeHead(incoming.statusCode ?? 502, output);
      response.flushHeaders(); incoming.pipe(response);
      incoming.once("end", resolve);
    });
    upstream.on("error", () => { if (!response.headersSent) reply(response, 502, {error: {message: "服務暫時無法連線，請稍後再試。"}}); else response.destroy(); resolve(); });
    response.once("close", () => { upstream.destroy(); resolve(); });
    if (raw !== undefined) upstream.end(raw); else request.pipe(upstream);
  });
}

async function localRequest(port: number, path: string, host: string, cookie: string, init?: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({hostname: "127.0.0.1", port, path: `/api/v1/${path}`, method: init?.method ?? "GET", headers: {...init?.headers as Record<string,string>, host, cookie}, timeout: 10000}, response => {
      const chunks: Buffer[] = []; let length = 0;
      response.on("data", chunk => { length += chunk.length; if (length > 4 * 1024 * 1024) request.destroy(new Error("Control response exceeded limit")); else chunks.push(chunk); });
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), {status: response.statusCode, headers: response.headers as Record<string,string>})));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Model service timed out"))); request.on("error", reject);
    request.end(typeof init?.body === "string" ? init.body : undefined);
  });
}

export async function startServer(config: Config, engine?: Engine, hostMemory?: Options["hostMemory"]) {
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(config.domain) && config.domain !== "") throw new Error("Invalid application domain");
  if (![config.port, config.upstreamPort].every(port => Number.isInteger(port) && port > 1024 && port < 65536) || config.port === config.upstreamPort) throw new Error("Invalid service ports");
  mkdirSync(config.state, {recursive: true});
  const secretFile = join(config.state, "session-key");
  if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32), {mode: 0o600, flag: "wx"});
  const sessions = new AppSessions(readFileSync(secretFile));
  let revision = "development";
  const buildInfo = join(config.root, "build-info.json");
  if (existsSync(buildInfo)) revision = (JSON.parse(readFileSync(buildInfo, "utf8")) as {revision: string}).revision;
  const rootHost = config.domain || `127.0.0.1:${config.port}`;
  let serviceCookie = "";
  async function control(path: string, init?: RequestInit): Promise<Response> {
    return localRequest(config.upstreamPort, path, rootHost, serviceCookie, init);
  }
  async function modelState(): Promise<ModelState> {
    let response = await control("status");
    if (response.status === 401) {
      const login = await control("session", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({username: process.env.AIAS_ADMIN_USERNAME ?? "user", password: process.env.AIAS_ADMIN_PASSWORD ?? "user"})});
      if (!login.ok) throw new Error("應用管理服務無法登入模型服務。");
      serviceCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
      response = await control("status");
    }
    if (!response.ok) throw new Error("模型服務暫時無法連線。");
    return await response.json() as ModelState;
  }
  async function inferenceKey(): Promise<string> {
    const configured = secret("AIAS_MODEL_KEY", config.model?.keyFile);
    if (configured) return configured;
    await modelState();
    const response = await control("api-key");
    if (!response.ok) throw new Error("無法取得模型金鑰。");
    return (await response.json() as {key: string}).key;
  }
  const model = config.model ? {url: config.model.url ?? "http://aias-mcp-1:11400/v1/chat/completions", name: config.model.name, network: config.model.url ? config.model.network : config.model.network ?? "aias_default", extra: config.model.extra, key: inferenceKey} : undefined;
  loadMade(config.state);
  const docker = engine ?? new DockerEngine({root: config.root, distro: config.distro, image: config.image, model});
  const reportVRAM = async (mib: number, idle: number) => {
    await modelState();
    const response = await control("applications/gpu", {method: "PUT", headers: {"content-type": "application/json"}, body: JSON.stringify({mib, idle_mib: idle})});
    if (!response.ok) throw new Error(`model service answered ${response.status}`);
  };
  const manager = new AppManager({state: config.state, engine: docker, modelState, hostMemory, gpu: config.gpu !== false && !cpuImage(config.image), cpuImage: cpuImage(config.image), reportVRAM});
  let making: Promise<unknown> = Promise.resolve();
  async function make(prompt: string, id?: string): Promise<{id: string; title: string; reply: string; startError?: string}> {
    const writerKey = secret("AIAS_WRITER_KEY", config.writer?.keyFile);
    if (!config.writer || !writerKey) throw new Error("這台電腦還沒設定寫程式的模型。");
    if (!docker.check) throw new Error("應用執行環境不支援做新應用。");
    const prior = id ? getRecipe(id) : undefined;
    if (id && (!madeID.test(id) || prior?.worker !== "made")) throw new Error("只能修改在商店裡做的應用。");
    const {keyFile: _, ...writerSettings} = config.writer;
    const writer: Writer = {...writerSettings, key: writerKey};
    const history: Message[] = prior?.made?.messages ?? [];
    const messages: Message[] = [...history, {role: "user", content: prompt}];
    let source = await write(writer, messages);
    let error = await docker.check(source);
    if (error) {
      // One repair round: the writer sees the error, as a developer would.
      source = await write(writer, [...messages, {role: "assistant", content: source}, {role: "user", content: `Running app.py failed with this error. Return the whole fixed app.py.\n\n${error.slice(-2000)}`}]);
      error = await docker.check(source);
      if (error) { console.error("Made application check failure:", error.slice(-2000)); throw new Error("做出來的應用無法執行，請換個說法再試。"); }
    }
    const appID = prior?.id ?? `made-${createHash("sha256").update(randomBytes(16)).digest("hex").slice(0, 8)}`;
    const recipe: Recipe = {id: appID, title: title(source), description: (prior?.made?.messages[0]?.content ?? prompt).slice(0, 80), space: "", revision: "", likes: 0, license: "", ram_mib: 1024, disk_mib: 512, worker: "made", runtime: "CPU", source,
      made: {messages: [...messages, {role: "assistant" as const, content: source}].slice(-12), created: prior?.made?.created ?? Date.now()}};
    if (prior) await manager.stop(appID);
    saveMade(config.state, recipe);
    const result = {id: appID, title: recipe.title, reply: prior ? "改好了。" : "做好了。"};
    // The recipe is saved and the writer is paid for: a failed start must not look like a failed make.
    try { await manager.start(appID); } catch (e) { return {...result, startError: e instanceof Error ? e.message : "應用沒有啟動，請到「我的」再試一次。"}; }
    return result;
  }
  async function authenticated(request: IncomingMessage): Promise<boolean> {
    const result = await localRequest(config.upstreamPort, "session", request.headers.host ?? rootHost, request.headers.cookie ?? "");
    return result.ok && (await result.json() as {authenticated?: boolean}).authenticated === true;
  }
  const localApps = new Map<string, ReturnType<typeof createServer>>();
  const localPorts = new Map<string, number>();
  async function localPort(id: string): Promise<number> {
    if (localPorts.has(id)) return localPorts.get(id)!;
    const server = createServer((request, response) => { void handle(request, response, id); });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Unable to allocate application port");
    localApps.set(id, server); localPorts.set(id, address.port); return address.port;
  }
  async function handle(request: IncomingMessage, response: ServerResponse, localID?: string) {
    response.setHeader("x-content-type-options", "nosniff"); response.setHeader("referrer-policy", "no-referrer");
    try {
      const host = request.headers.host ?? "";
      const route = localID && /^127\.0\.0\.1:\d+$/.test(host) ? {kind: "app", id: localID} : routeHost(host, config.domain);
      if (route.kind === "invalid") { reply(response, 421, {error: "unrecognized host"}); return; }
      if (!sameOrigin(request.headers.origin, host)) { reply(response, 403, {error: "cross-origin request"}); return; }
      const url = new URL(request.url ?? "/", `http://${host}`);
      if (route.kind === "app") {
        const id = route.id!;
        const running = manager.running.get(id);
        if (!getRecipe(id) || !running || manager.entries.get(id)?.phase !== "ready") { reply(response, 503, {error: "應用尚未啟動，請回商店啟動。"}); return; }
        const cookieName = `aias-app-${id}`;
        if (url.pathname === "/.aias/launch" && request.method === "GET") {
          const token = sessions.redeem(url.searchParams.get("ticket") ?? "", id);
          if (!token) { reply(response, 401, {error: "開啟連結已失效，請從商店重新開啟。"}); return; }
          response.writeHead(303, {location: "/", "cache-control": "no-store", "set-cookie": `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${localID ? "" : "; Secure"}`}); response.end(); return;
        }
        if (!sessions.valid(cookieValue(request.headers.cookie, cookieName), id)) { reply(response, 401, {error: "請從 AI App Store 開啟應用。"}); return; }
        if (Number(request.headers["content-length"] ?? 0) > 20 * 1024 * 1024) { reply(response, 413, {error: "上傳檔案過大。"}); return; }
        const active = request.method === "POST" || /\/(queue|call)\//.test(url.pathname);
        if (!active) { await forward(request, response, running.port, running.secret); return; }
        // A waiting request counts as active too: the app must not move or stop under it.
        let counted = running; counted.active++;
        let release = () => {};
        try {
          const gone = new AbortController(); response.once("close", () => gone.abort());
          release = await manager.gpuTurn(id, gone.signal);
          // The app may have started again while this request waited: use its current port and secret.
          const current = manager.running.get(id);
          if (!current || manager.entries.get(id)?.phase !== "ready") { reply(response, 503, {error: "應用尚未啟動，請回商店啟動。"}); return; }
          if (current !== counted) { counted.active--; counted = current; counted.active++; }
          await forward(request, response, counted.port, counted.secret);
        } finally { counted.active--; release(); }
        return;
      }
      if (route.kind === "store" && url.pathname === "/api/v1/make" && request.method === "POST") {
        if (!await authenticated(request)) { reply(response, 401, {error: {message: "請先登入。"}}); return; }
        const data = JSON.parse(await body(request, 8192) || "{}") as {prompt?: unknown; id?: unknown};
        const prompt = typeof data.prompt === "string" ? data.prompt.trim() : "";
        if (!prompt || prompt.length > 2000) throw new Error("請用一段話說想做什麼，2,000 字以內。");
        if (data.id !== undefined && typeof data.id !== "string") throw new Error("找不到這個應用。");
        // One make at a time keeps the writer's cost and the host's memory bounded.
        const result = making.then(() => make(prompt, data.id as string | undefined)); making = result.catch(() => {});
        reply(response, 200, await result); return;
      }
      if (route.kind === "store" && /^\/api\/v1\/make\/made-[a-f0-9]{8}$/.test(url.pathname) && request.method === "GET") {
        if (!await authenticated(request)) { reply(response, 401, {error: {message: "請先登入。"}}); return; }
        const recipe = getRecipe(url.pathname.split("/")[4]!);
        if (recipe?.worker !== "made") { reply(response, 404, {error: {message: "找不到這個應用。"}}); return; }
        reply(response, 200, {id: recipe.id, title: recipe.title, requests: (recipe.made?.messages ?? []).filter(row => row.role === "user").map(row => row.content), source: recipe.source}); return;
      }
      if (route.kind === "store" && (url.pathname === "/api/v1/apps" || url.pathname.startsWith("/api/v1/apps/"))) {
        if (!await authenticated(request)) { reply(response, 401, {error: {message: "請先登入。"}}); return; }
        const parts = url.pathname.split("/").filter(Boolean);
        const id = parts[3]; const action = parts[4];
        if (parts.length === 3 && request.method === "GET") { reply(response, 200, {applications: manager.list(), version: "0.4.0-dev.3", revision}); return; }
        if (!id || !getRecipe(id) || parts.length !== 5 || request.method !== "POST") { reply(response, 404, {error: {message: "找不到這個操作。"}}); return; }
        const parsed = JSON.parse(await body(request) || "{}");
        if (Object.keys(parsed).length > 0) throw new Error("應用使用已驗證的預設設定。");
        if (action === "start") { reply(response, 202, await manager.start(id)); return; }
        if (action === "stop" || action === "uninstall") { await manager.stop(id, action === "uninstall"); if (action === "uninstall") removeMade(config.state, id); reply(response, 200, {ok: true}); return; }
        if (action === "launch") {
          if (manager.entries.get(id)?.phase !== "ready") throw new Error("應用尚未啟動。");
          const origin = host === config.domain ? `https://app-${id}.${config.domain}` : `http://127.0.0.1:${await localPort(id)}`;
          reply(response, 200, {url: `${origin}/.aias/launch?ticket=${sessions.issue(id)}`}); return;
        }
        reply(response, 404, {error: {message: "找不到這個操作。"}}); return;
      }
      // Keep pending model allocations and applications within one host RAM budget.
      const mutation = url.pathname === "/api/v1/install" || /^\/api\/v1\/deployments\/[^/]+\/start$/.test(url.pathname);
      if (route.kind === "store" && request.method === "POST" && mutation && manager.reservation() > 0) {
        if (!await authenticated(request)) { reply(response, 401, {error: {message: "請先登入。"}}); return; }
        const raw = await body(request); const data = JSON.parse(raw);
        await manager.exclusive(async () => {
          const state = await modelState();
          const alias = url.pathname.split("/")[4];
          const catalogResponse = await control("recipes");
          if (!catalogResponse.ok) throw new Error("無法讀取模型配方。");
          const rows = await catalogResponse.json() as {recipes: {id: string; ram_mib: number}[]};
          const deployment = state.deployments.find(row => row.alias === alias) as (ModelState["deployments"][number] & {recipe_id?: string}) | undefined;
          const recipe = rows.recipes.find(row => row.id === (data.recipe_id ?? deployment?.recipe_id));
          if (!recipe) throw new Error("找不到模型配方。");
          // Which apps are idle changes with every request: the plan must count only what can move now.
          await manager.reportVRAM();
          const planResponse = await control("plan", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({recipe_id: recipe.id})});
          if (!planResponse.ok) throw new Error("無法計算模型資源。");
          const plan = await planResponse.json() as {fits?: boolean; evict: string[]; yield_apps?: boolean; yield_mib?: number};
          const starting = data.start !== false && deployment?.phase !== "ready";
          const approved = Array.isArray(data.approve_evict) ? (data.approve_evict as unknown[]).filter((alias): alias is string => typeof alias === "string") : [];
          // Refuse before any app moves to CPU: the model service would refuse this start anyway.
          const unapproved = plan.fits ? [] : plan.evict.filter(alias => !approved.includes(alias));
          if (starting && unapproved.length > 0) throw new Error(`啟動需要先停止 ${unapproved.join("、")}，請重新確認。`);
          // The model needs GPU memory idle applications hold: only as many as it needs move to CPU, the person does nothing.
          // The model service plans the start again without them. It stops only the models the person approved
          // (approve_evict, the list the dialog showed) and refuses when it would need any other.
          if (plan.yield_apps && starting) await manager.yieldGPU(plan.yield_mib || undefined);
          if (starting && !await manager.memoryFits(recipe.ram_mib, alias, plan.evict, "model")) throw new Error("記憶體不足，請先停止其他應用。");
          await forward(request, response, config.upstreamPort, undefined, raw);
        });
        return;
      }
      // The dialog's plan counts only the GPU memory idle apps can give back: send the current figure first.
      if (route.kind === "store" && request.method === "POST" && url.pathname === "/api/v1/plan" && manager.gpuReservation() > 0 && await authenticated(request)) await manager.reportVRAM();
      await forward(request, response, config.upstreamPort);
    } catch (error) {
      if (!response.headersSent) reply(response, 409, {error: {message: error instanceof Error ? error.message : "操作失敗，請重試。"}});
      else response.destroy();
    }
  }
  const server = createServer((request, response) => { void handle(request, response); });
  server.requestTimeout = 5 * 60_000;
  server.on("upgrade", (_request, socket) => { socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(config.port, "127.0.0.1", resolve); });
  void manager.restore();
  const healthTimer = setInterval(() => void manager.reconcile(), 10000);
  return {server, manager, close: async () => { clearInterval(healthTimer); server.close(); for (const local of localApps.values()) local.close(); await manager.close(); }};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf("--config");
  if (index < 0 || !process.argv[index + 1]) throw new Error("--config is required");
  const config = JSON.parse(readFileSync(process.argv[index + 1]!, "utf8")) as Config;
  config.root ??= dirname(dirname(fileURLToPath(import.meta.url)));
  const service = await startServer(config);
  console.log(`AIAS application gateway listening on 127.0.0.1:${config.port}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void service.close().finally(() => process.exit(0)); setTimeout(() => process.exit(1), 30000).unref(); });
}
