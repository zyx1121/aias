import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import type { Recipe } from "./catalog.js";

export type Runtime = {port: number; secret: string; active: number; gpu?: boolean; device?: "gpu" | "cpu"; reason?: string};
/** Where an app computes. A CPU placement carries the reason the page shows. */
export type Placement = {gpu: boolean; reason?: string};
export interface Engine {
  memoryBudget(): Promise<number>;
  ensure(signal: AbortSignal): Promise<void>;
  prepare(recipe: Recipe, signal: AbortSignal): Promise<void>;
  start(recipe: Recipe, secret: string, signal: AbortSignal, placement?: Placement): Promise<Runtime>;
  stop(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  ready(id: string, runtime: Runtime): Promise<boolean>;
  /** Build a made application's interface once with no network. Returns the error text, or "" when it loads. */
  check?(source: string, signal?: AbortSignal): Promise<string>;
}
/** Where a made application's door sends chat requests. The key comes from the gateway at start time. */
export type ModelRoute = {url: string; name: string; network?: string; extra?: Record<string, unknown>; key: () => Promise<string>};
export type DockerOptions = {root: string; distro?: string; image: string; model?: ModelRoute};
const owner = "tw.zyx.aias.application";
/** aias-apps:sha-<commit> is the CUDA image, aias-apps:sha-<commit>-cpu the CPU image that the MSI carries. */
export const applicationImage = /^aias-apps:(sha-[a-f0-9]{40}(-cpu)?|development)$/;
/** The CPU image never asks for the GPU: it has no CUDA builds to use it with. */
export const cpuImage = (image: string) => image.endsWith("-cpu");
const name = (id: string) => `aias-app-${id}`;
/** The line that names the error, for operators: not the traceback frames that follow it. */
export const failureLine = (text: string) => {
  const lines = text.trim().split("\n").map(line => line.trim()).filter(Boolean);
  return (lines.findLast(line => /^([A-Za-z_.]*(Error|Exception)\b|ERROR:)/.test(line) && !line.includes("CalledProcessError")) ?? lines.at(-1) ?? "").slice(0, 600);
};

export class DockerEngine implements Engine {
  private prepared?: Promise<void>;
  constructor(readonly options: DockerOptions) {
    if (!applicationImage.test(options.image)) throw new Error("Invalid application image tag");
  }
  private command(args: string[], signal?: AbortSignal, input?: string, timeout = 20 * 60_000, environment: Record<string, string> = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const command = this.options.distro ? "wsl.exe" : "docker";
      const prefix = this.options.distro ? ["--distribution", this.options.distro, "--user", "root", "--exec", "docker"] : [];
      const env = {...process.env, ...environment};
      if (this.options.distro && Object.keys(environment).length) env.WSLENV = [process.env.WSLENV, ...Object.keys(environment)].filter(Boolean).join(":");
      const child = spawn(command, [...prefix, ...args], {env, windowsHide: true, signal, stdio: ["pipe", "pipe", "pipe"]});
      let output = ""; let errors = "";
      const timer = setTimeout(() => child.kill(), timeout);
      child.stdout.on("data", data => { if (output.length < 2 * 1024 * 1024) output += data.toString(); });
      child.stderr.on("data", data => { errors = (errors + data.toString()).slice(-4000); });
      child.once("error", () => { clearTimeout(timer); reject(new Error(signal?.aborted ? "已取消。" : "Docker 執行環境無法啟動。")); });
      child.once("close", code => { clearTimeout(timer); if (code !== 0 && errors && !signal?.aborted) console.error("Application container failure:", errors); code === 0 ? resolve((output + (args[0] === "logs" ? errors : "")).trim()) : reject(Object.assign(new Error(signal?.aborted ? "已取消。" : "應用容器操作未完成，請查看執行記錄。"), {detail: failureLine(errors)})); });
      child.stdin.on("error", () => {}); child.stdin.end(input);
    });
  }
  private async inspect(container: string): Promise<Record<string, any> | undefined> {
    const found = await this.command(["ps", "--all", "--filter", `name=^/${container}$`, "--format", "{{.ID}}"], undefined, undefined, 10000);
    if (!found) return;
    return (JSON.parse(await this.command(["inspect", container], undefined, undefined, 10000)) as Record<string, any>[])[0];
  }
  private async remove(id: string, suffix = "") {
    const container = name(id) + suffix; const info = await this.inspect(container);
    if (!info) return;
    if (info.Config?.Labels?.[owner] !== id) throw new Error("容器名稱已被其他服務使用。");
    await this.command(["rm", "--force", container], undefined, undefined, 30000);
  }
  async memoryBudget() { return Number(await this.command(["info", "--format", "{{.MemTotal}}"], undefined, undefined, 30000)) / (1024 * 1024); }
  async ensure(signal: AbortSignal) {
    this.prepared ??= (async () => {
      await this.command(["info"], undefined, undefined, 30000);
      try { await this.command(["image", "inspect", this.options.image], undefined, undefined, 10000); return; } catch { /* Load the exact packaged image on first installation. */ }
      // The MSI carries only the CPU image. The CUDA image is fetched by scripts/install-apps.ps1.
      const packaged = readFileSync(join(this.options.root, "runtime-image-tag.txt"), "utf8").trim();
      if (packaged !== this.options.image) throw new Error("應用執行環境尚未下載，請重新執行安裝。");
      const archive = join(this.options.root, "runtime-image.tar.gz");
      const expected = readFileSync(join(this.options.root, "runtime-image.sha256"), "utf8").trim().split(/\s+/)[0];
      const hash = createHash("sha256"); for await (const chunk of createReadStream(archive)) hash.update(chunk);
      if (hash.digest("hex") !== expected) throw new Error("應用執行環境檔案校驗失敗。");
      const source = this.options.distro ? archive.replace(/^([A-Za-z]):[\\/]/, (_, drive: string) => `/mnt/${drive.toLowerCase()}/`).replaceAll("\\", "/") : archive;
      await this.command(["load", "--input", source]);
      await this.command(["image", "inspect", this.options.image], undefined, undefined, 10000);
    })().catch(error => { this.prepared = undefined; throw error; });
    await Promise.race([this.prepared, new Promise<never>((_, reject) => { if (signal.aborted) reject(new Error("已取消。")); else signal.addEventListener("abort", () => reject(new Error("已取消。")), {once: true}); })]);
  }
  private limits(recipe: Recipe) {
    return ["--label", `${owner}=${recipe.id}`, "--memory", `${recipe.ram_mib}m`, "--memory-swap", `${recipe.ram_mib}m`, "--cpus", String(Math.min(4, availableParallelism())), "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=256m", "--mount", `type=volume,src=${name(recipe.id)},dst=/data`];
  }
  private specification(recipe: Recipe) {
    if (recipe.original) return ["--spec", JSON.stringify({space: recipe.space, revision: recipe.revision, ...recipe.original})];
    return recipe.pipeline ? ["--spec", JSON.stringify({...recipe.pipeline, title: recipe.title, space: recipe.space})] : [];
  }
  /** Prepare a Space's own code behind a proxy that reaches only the Hub and the package indexes. */
  private async prepareOriginal(recipe: Recipe, signal: AbortSignal) {
    const proxy = name(recipe.id) + "-prepare-door";
    await this.network(recipe.id); await this.remove(recipe.id, "-prepare-door");
    try {
      await this.command(["run", "--detach", "--name", proxy, "--label", `${owner}=${recipe.id}`, "--memory", "128m", "--memory-swap", "128m", "--cpus", "1", "--pids-limit", "64", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--entrypoint", "python", this.options.image, "/app/door.py", "--proxy", "3128"], signal, undefined, 60_000);
      await this.command(["network", "connect", "--alias", "proxy", name(recipe.id), proxy], signal, undefined, 30000);
      const via = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].flatMap(key => ["--env", `${key}=http://proxy:3128`]);
      await this.command(["run", "--rm", "--name", name(recipe.id) + "-prepare", ...this.limits(recipe), "--network", name(recipe.id), ...via, "--env", "NO_PROXY=localhost,127.0.0.1", this.options.image, "prepare", "original", "--data", "/data", ...this.specification(recipe)], signal, undefined, 45 * 60_000);
    } finally {
      const refused = (await this.command(["logs", proxy], undefined, undefined, 10000).catch(() => "")).split("\n").filter(line => line.startsWith("proxy refused"));
      if (refused.length) console.error(`Preparation of ${recipe.id} was refused:`, [...new Set(refused)].slice(0, 20).join("; "));
      await this.remove(recipe.id, "-prepare-door");
    }
  }
  async prepare(recipe: Recipe, signal: AbortSignal) {
    await this.command(["volume", "create", "--label", `${owner}=${recipe.id}`, name(recipe.id)], signal);
    const volumes = JSON.parse(await this.command(["volume", "inspect", name(recipe.id)], signal));
    if (volumes[0]?.Labels?.[owner] !== recipe.id) throw new Error("資料名稱已被其他服務使用。");
    await this.remove(recipe.id, "-prepare");
    signal.throwIfAborted();
    if (recipe.worker === "original") { await this.prepareOriginal(recipe, signal); return; }
    if (recipe.worker === "made") {
      await this.command(["run", "--rm", "--interactive", "--network", "none", "--name", name(recipe.id) + "-prepare", ...this.limits(recipe), this.options.image, "prepare", "made", "--data", "/data"], signal, recipe.source ?? "", 120_000);
      return;
    }
    await this.command(["run", "--rm", "--name", name(recipe.id) + "-prepare", ...this.limits(recipe), this.options.image, "prepare", recipe.worker, "--data", "/data", ...this.specification(recipe)], signal);
  }
  private async network(id: string) {
    const found = await this.command(["network", "ls", "--filter", `name=^${name(id)}$`, "--format", "{{.Name}}"], undefined, undefined, 10000);
    if (found) {
      const networks = JSON.parse(await this.command(["network", "inspect", name(id)], undefined, undefined, 10000));
      if (networks[0]?.Labels?.[owner] !== id || networks[0]?.Internal !== true || networks[0]?.Options?.["com.docker.network.bridge.gateway_mode_ipv4"] !== "isolated") throw new Error("網路名稱已被其他服務使用。");
      return;
    }
    await this.command(["network", "create", "--internal", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated", "--opt", "com.docker.network.bridge.gateway_mode_ipv6=isolated", "--label", `${owner}=${id}`, name(id)], undefined, undefined, 30000);
  }
  async start(recipe: Recipe, secret: string, signal: AbortSignal, placement: Placement = {gpu: false, reason: "no-gpu"}): Promise<Runtime> {
    const gpu = placement.gpu;
    const device = gpu ? ["--gpus", "all", "--env", "AIAS_GPU=1"] : ["--env", "AIAS_GPU=0", "--env", `AIAS_GPU_REASON=${placement.reason ?? "no-gpu"}`];
    await this.remove(recipe.id, "-door"); await this.remove(recipe.id); signal.throwIfAborted();
    // The application joins only its own internal network: no route out, no other application on it,
    // and no host address on the bridge (isolated gateway mode, Docker 28 or later).
    await this.network(recipe.id);
    await this.command(["run", "--detach", "--name", name(recipe.id), ...this.limits(recipe), "--network", name(recipe.id), "--network-alias", "app", ...device, "--env", "AIAS_WORKER_SECRET", ...(recipe.worker === "original" ? ["--entrypoint", "/data/venv/bin/python", this.options.image, "/app/runtime.py"] : [this.options.image]), "serve", recipe.worker, "--data", "/data", "--port", "7860", ...this.specification(recipe)], signal, undefined, 20 * 60_000, {AIAS_WORKER_SECRET: secret});
    // The door is the only container that reaches both the store and the application.
    const model = recipe.worker === "made" ? this.options.model : undefined;
    const environment: Record<string, string> = model ? {AIAS_MODEL_URL: model.url, AIAS_MODEL_NAME: model.name, AIAS_MODEL_KEY: await model.key(), AIAS_MODEL_EXTRA: JSON.stringify(model.extra ?? {})} : {};
    const modelArgs = model ? ["--model-listen", "8080"] : [];
    const env = Object.keys(environment).flatMap(key => ["--env", key]);
    await this.command(["run", "--detach", "--name", name(recipe.id) + "-door", "--label", `${owner}=${recipe.id}`, "--memory", "64m", "--memory-swap", "64m", "--cpus", "0.5", "--pids-limit", "32", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--publish", "127.0.0.1::7860", ...env, "--entrypoint", "python", this.options.image, "/app/door.py", "--listen", "7860", "--target", "app:7860", ...modelArgs], signal, undefined, 60_000, environment);
    await this.command(["network", "connect", ...(model ? ["--alias", "store"] : []), name(recipe.id), name(recipe.id) + "-door"], signal, undefined, 30000);
    if (model?.network) await this.command(["network", "connect", model.network, name(recipe.id) + "-door"], signal, undefined, 30000);
    const info = await this.inspect(name(recipe.id) + "-door");
    const port = Number(info?.NetworkSettings?.Ports?.["7860/tcp"]?.[0]?.HostPort);
    if (!Number.isInteger(port) || port < 1024) throw new Error("無法取得應用連線埠。");
    return {port, secret, active: 0, gpu};
  }
  async ready(id: string, runtime: Runtime) {
    try {
      const response = await fetch(`http://127.0.0.1:${runtime.port}/health`, {headers: {"x-aias-worker": runtime.secret}, signal: AbortSignal.timeout(2000)});
      if (!response.ok) return false;
      const health = await response.json() as {ready?: boolean; device?: string; reason?: unknown};
      // The app reports where it really computes: a lost GPU shows as CPU with its reason.
      if (health.device === "gpu" || health.device === "cpu") Object.assign(runtime, {device: health.device, reason: health.device === "cpu" && typeof health.reason === "string" ? health.reason.slice(0, 40) : undefined});
      return health.ready === true;
    } catch {
      const info = await this.inspect(name(id));
      if (!info?.State?.Running) {
        if (info) console.error("Application startup failure:", (await this.command(["logs", "--tail", "40", name(id)], undefined, undefined, 10000)).slice(-6000));
        // A request that used up the app's memory: the kernel killed it, and the store may start it again.
        throw Object.assign(new Error("應用初始化或執行失敗，請重試。詳細原因已記錄在容器記錄。"), {oom: info?.State?.OOMKilled === true});
      }
      return false;
    }
  }
  check(source: string, signal?: AbortSignal): Promise<string> {
    // Same limits as a running app, no volume and no network. The writer sees the error text once.
    const args = ["run", "--rm", "--interactive", "--network", "none", "--label", `${owner}=check`, "--memory", "1024m", "--memory-swap", "1024m", "--cpus", "1", "--pids-limit", "128", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m", this.options.image, "check", "made", "--data", "/tmp/data"];
    return new Promise(resolve => {
      const command = this.options.distro ? "wsl.exe" : "docker";
      const prefix = this.options.distro ? ["--distribution", this.options.distro, "--user", "root", "--exec", "docker"] : [];
      const child = spawn(command, [...prefix, ...args], {windowsHide: true, signal, stdio: ["pipe", "pipe", "pipe"]});
      let errors = ""; const timer = setTimeout(() => child.kill(), 120_000);
      child.stderr.on("data", data => { errors = (errors + data.toString()).slice(-3000); });
      child.stdout.resume();
      child.once("error", () => { clearTimeout(timer); resolve("The check could not start."); });
      child.once("close", code => { clearTimeout(timer); resolve(code === 0 ? "" : errors.trim() || `The app exited with code ${code}.`); });
      child.stdin.on("error", () => {}); child.stdin.end(source);
    });
  }
  async stop(id: string) {
    await this.remove(id, "-prepare"); await this.remove(id, "-prepare-door"); await this.remove(id, "-door"); await this.remove(id);
    const found = await this.command(["network", "ls", "--filter", `name=^${name(id)}$`, "--format", "{{.Name}}"], undefined, undefined, 10000);
    if (!found) return;
    const networks = JSON.parse(await this.command(["network", "inspect", name(id)], undefined, undefined, 10000));
    if (networks[0]?.Labels?.[owner] === id) await this.command(["network", "rm", name(id)], undefined, undefined, 30000);
  }
  /** The packages and model revisions an original Space installed, read from its volume without running it. */
  async lock(id: string) {
    const text = await this.command(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "128m", "--entrypoint", "cat", "--volume", `${name(id)}:/data:ro`, this.options.image, "/data/lock.json"], undefined, undefined, 30000);
    return JSON.parse(text) as unknown;
  }
  async uninstall(id: string) {
    await this.stop(id);
    const found = await this.command(["volume", "ls", "--filter", `name=^${name(id)}$`, "--format", "{{.Name}}"], undefined, undefined, 10000);
    if (!found) return;
    const volumes = JSON.parse(await this.command(["volume", "inspect", name(id)]));
    if (volumes[0]?.Labels?.[owner] !== id) throw new Error("資料不屬於這個應用。");
    await this.command(["volume", "rm", name(id)], undefined, undefined, 30000);
  }
}
