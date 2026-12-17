import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { freemem, totalmem } from "node:os";
import { catalog, getRecipe, versionForRecipe, vramFor, type Recipe } from "./catalog.js";
import type { Engine, Placement, Runtime } from "./engine.js";

export type Phase = "stopped" | "preparing" | "dependencies" | "downloading" | "loading" | "ready" | "stopping" | "error";
export type Entry = {id: string; installed: boolean; desired: boolean; phase: Phase; error?: string; version?: string; finished?: number};
export type ModelState = {gpu?: {backend?: string; shared_memory?: boolean; memory_total_mib?: number}; gpu_error?: string; budget_mib?: number; deployments: {alias: string; ram_mib: number; vram_mib?: number; phase: string}[]};
export type Options = {state: string; engine: Engine; modelState: () => Promise<ModelState>; hostMemory?: () => {total: number; free: number};
  /** Applications may use the model service's NVIDIA GPU. An Intel GPU (shared memory) is never given to them. */ gpu?: boolean;
  /** Tell the model service how much GPU memory applications hold, so it plans around them. */ reportVRAM?: (mib: number) => Promise<void>};
const mib = 1024 * 1024;
const activePhases = new Set<Phase>(["preparing", "dependencies", "downloading", "loading", "ready", "stopping"]);

export class AppManager {
  entries = new Map<string, Entry>();
  running = new Map<string, Runtime>();
  private attempts = new Map<string, {controller: AbortController; task: Promise<void>}>();
  private serial: Promise<unknown> = Promise.resolve();
  private closing = false;
  private restoring = true;
  private reconciling = false;
  private healthFailures = new Map<string, number>();
  private oomRestarts = new Map<string, number>();
  constructor(readonly options: Options) {
    mkdirSync(options.state, {recursive: true});
    const file = join(options.state, "applications.json");
    if (existsSync(file)) for (const row of JSON.parse(readFileSync(file, "utf8")) as Entry[]) if (getRecipe(row.id)) this.entries.set(row.id, {...row, phase: row.desired || activePhases.has(row.phase) ? "stopping" : "stopped"});
  }
  list() {
    return catalog.map(({source: _source, made, ...recipe}) => {
      const runtime = this.running.get(recipe.id);
      return {...recipe, made: made !== undefined, ...(this.entries.get(recipe.id) ?? {phase: "stopped", installed: false}), active_requests: runtime?.active ?? 0,
        ...(runtime?.device ? {device: runtime.device, ...(runtime.reason ? {device_reason: runtime.reason} : {})} : {})};
    });
  }
  /** GPU memory held by running applications that were given the GPU and did not report computing on CPU. */
  gpuReservation(except?: string) { return [...this.running].filter(([id, runtime]) => id !== except && runtime.gpu && runtime.device !== "cpu").reduce((sum, [id]) => sum + vramFor(getRecipe(id)!), 0); }
  private async reportVRAM() { await (this.options.reportVRAM?.(this.gpuReservation()) ?? Promise.resolve()).catch(error => console.error("Application GPU memory report failed:", error instanceof Error ? error.message : error)); }
  /**
   * Give the GPU back to a model: restart each idle GPU application on CPU (reason gpu-full).
   * Runs inside exclusive(). An app serving a request keeps the GPU.
   */
  async yieldGPU() {
    for (const [id, runtime] of [...this.running]) {
      const recipe = getRecipe(id);
      if (!recipe || !runtime.gpu || runtime.device === "cpu" || runtime.active > 0 || this.entries.get(id)?.phase !== "ready") continue;
      await this.relaunch(recipe, {gpu: false, reason: "gpu-full"});
    }
    await this.reportVRAM();
  }
  /** Start a running app again in place, with the given placement. Runs inside exclusive(). */
  private async relaunch(recipe: Recipe, placement: Placement) {
    const id = recipe.id;
    this.phase(id, "loading");
    try {
      await this.options.engine.stop(id); this.running.delete(id);
      const next = await this.options.engine.start(recipe, randomBytes(32).toString("hex"), AbortSignal.timeout(5 * 60_000), placement); this.running.set(id, next);
      const deadline = Date.now() + 5 * 60_000;
      while (!await this.options.engine.ready(id, next)) { if (Date.now() > deadline) throw new Error("載入應用逾時，請重試。"); await new Promise(resolve => setTimeout(resolve, 500)); }
      this.phase(id, "ready");
    } catch (error) {
      await this.options.engine.stop(id).catch(() => {}); this.running.delete(id);
      this.phase(id, "error", error instanceof Error ? error.message : "應用重新啟動失敗，請重試。");
    }
  }
  /** GPU when the host has one and the app's memory fits beside the models; otherwise CPU, with the reason. */
  async placement(recipe: Recipe): Promise<Placement> {
    if (vramFor(recipe) === 0) return {gpu: false, reason: "no-framework"};
    if (!this.options.gpu) return {gpu: false, reason: "no-gpu"};
    const state = await this.options.modelState();
    if (state.gpu_error || !state.gpu?.memory_total_mib || state.gpu.shared_memory) return {gpu: false, reason: "no-gpu"};
    const models = state.deployments.filter(row => ["installing", "starting", "ready", "stopping", "unhealthy"].includes(row.phase)).reduce((sum, row) => sum + (row.vram_mib ?? 0), 0);
    const budget = state.budget_mib ?? state.gpu.memory_total_mib - 1536;
    return models + this.gpuReservation(recipe.id) + vramFor(recipe) <= budget ? {gpu: true} : {gpu: false, reason: "gpu-full"};
  }
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.serial.then(work); this.serial = result.catch(() => {}); return result;
  }
  private save() {
    const path = join(this.options.state, "applications.json");
    writeFileSync(path + ".tmp", JSON.stringify([...this.entries.values()]), {mode: 0o600}); renameSync(path + ".tmp", path);
  }
  private phase(id: string, phase: Phase, error?: string) {
    const row = this.entries.get(id)!; Object.assign(row, {phase, error});
    if (phase === "ready" || phase === "error") row.finished = Date.now(); this.save();
  }
  reservation() { return catalog.filter(recipe => activePhases.has(this.entries.get(recipe.id)?.phase ?? "stopped")).reduce((sum, recipe) => sum + recipe.ram_mib, 0); }
  async memoryFits(extra: number, modelID?: string, evict: string[] = [], kind: "application" | "model" = "application"): Promise<boolean> {
    const state = await this.options.modelState();
    const models = state.deployments.filter(row => ["installing", "starting", "ready", "stopping", "unhealthy"].includes(row.phase) && row.alias !== modelID && !evict.includes(row.alias)).reduce((sum, row) => sum + row.ram_mib, 0);
    const pending = catalog.filter(recipe => ["preparing", "dependencies", "downloading", "loading"].includes(this.entries.get(recipe.id)?.phase ?? "")).reduce((sum, recipe) => sum + recipe.ram_mib, 0);
    const containerBudget = await this.options.engine.memoryBudget();
    const containerModels = state.gpu?.backend === "openvino" ? 0 : models;
    const containerNeed = kind === "model" && state.gpu?.backend === "openvino" ? 0 : extra;
    const host = this.options.hostMemory?.() ?? {total: totalmem() / mib, free: freemem() / mib};
    return containerNeed + containerModels + this.reservation() + 1024 <= containerBudget && extra + models + this.reservation() + 4096 <= host.total && extra + pending + 2048 <= host.free;
  }
  async start(id: string): Promise<Entry> {
    return this.exclusive(async () => {
      if (this.closing) throw new Error("應用服務正在重新啟動，請稍後再試。");
      if (this.restoring) throw new Error("正在恢復應用狀態，請稍後再試。");
      const recipe = getRecipe(id); if (!recipe) throw new Error("找不到這個應用。");
      const prior = this.entries.get(id); if (prior && activePhases.has(prior.phase)) return {...prior};
      if (!await this.memoryFits(recipe.ram_mib)) throw new Error("記憶體不足，請先停止其他模型或應用。");
      const installed = prior?.installed === true && prior.version === versionForRecipe(recipe);
      const pendingDisk = catalog.filter(item => ["preparing", "dependencies", "downloading"].includes(this.entries.get(item.id)?.phase ?? "")).reduce((sum, item) => sum + item.disk_mib, 0);
      const disk = statfsSync(this.options.state);
      if (disk.bavail * disk.bsize < ((installed ? 512 : recipe.disk_mib) + pendingDisk + 2048) * mib) throw new Error("磁碟空間不足。");
      const entry: Entry = {id, installed, desired: true, phase: "preparing", version: versionForRecipe(recipe)}; this.entries.set(id, entry); this.save();
      const controller = new AbortController();
      const task = this.launch(recipe, controller.signal).catch(async error => {
        try { await this.options.engine.stop(id); } catch { /* Keep the reservation until operator recovery if cleanup fails. */
          this.phase(id, "stopping", "無法確認容器已停止，請重試停止操作。"); return;
        }
        this.running.delete(id); await this.reportVRAM();
        if (!controller.signal.aborted && !this.closing) this.phase(id, "error", error instanceof Error ? error.message : "啟動失敗，請重試。");
      });
      this.attempts.set(id, {controller, task}); return {...entry};
    });
  }
  private async launch(recipe: Recipe, signal: AbortSignal) {
    const id = recipe.id;
    await this.options.engine.ensure(signal); signal.throwIfAborted();
    await this.options.engine.stop(id); signal.throwIfAborted();
    if (!this.entries.get(id)?.installed) {
      this.phase(id, "downloading"); await this.options.engine.prepare(recipe, signal); signal.throwIfAborted();
      this.entries.get(id)!.installed = true; this.save();
    }
    this.phase(id, "loading");
    const runtime = await this.options.engine.start(recipe, randomBytes(32).toString("hex"), signal, await this.placement(recipe)); this.running.set(id, runtime);
    await this.reportVRAM();
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline && !signal.aborted && !this.closing) {
      if (await this.options.engine.ready(id, runtime)) { signal.throwIfAborted(); this.phase(id, "ready"); await this.reportVRAM(); return; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    signal.throwIfAborted(); throw new Error("載入應用逾時，請重試。");
  }
  async stop(id: string, uninstall = false) {
    return this.exclusive(async () => {
      const row = this.entries.get(id); if (!row) return;
      if ((this.running.get(id)?.active ?? 0) > 0) throw new Error("應用正在處理請求，請完成後再停止。");
      row.desired = false; this.phase(id, "stopping");
      const attempt = this.attempts.get(id); attempt?.controller.abort();
      await attempt?.task; await this.options.engine.stop(id); this.running.delete(id); this.attempts.delete(id); await this.reportVRAM();
      if (uninstall) { await this.options.engine.uninstall(id); this.entries.delete(id); this.save(); }
      else this.phase(id, "stopped");
    });
  }
  async restore() {
    const rows = [...this.entries.values()];
    // Windows startup tasks can begin before Docker and the model service are ready.
    const deadline = Date.now() + 120000;
    while (rows.length && !this.closing) {
      try { await this.options.engine.memoryBudget(); await this.options.modelState(); break; }
      catch {
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    if (this.closing) { this.restoring = false; return; }
    const recoverable: Entry[] = [];
    for (const row of rows) {
      try { await this.options.engine.stop(row.id); this.phase(row.id, "stopped"); recoverable.push(row); }
      catch { this.phase(row.id, "stopping", "請確認應用執行環境後重試停止。"); }
    }
    this.restoring = false;
    await this.reportVRAM();
    if (this.closing) return;
    for (const row of recoverable) if (row.desired && row.installed) await this.start(row.id).catch(error => this.phase(row.id, "error", error instanceof Error ? error.message : "請稍後重試啟動。"));
  }
  async reconcile() {
    if (this.closing || this.restoring || this.reconciling) return;
    this.reconciling = true;
    try {
      for (const [id, runtime] of this.running) {
        if (this.entries.get(id)?.phase !== "ready") continue;
        let failed = this.healthFailures.get(id) ?? 0;
        try { failed = await this.options.engine.ready(id, runtime) ? 0 : failed + 1; } catch (error) {
          failed = 3;
          // One request used up the app's memory (a picture too large for it). Start it again, so the
          // next request works, unless that already happened in the last 10 minutes.
          const recipe = getRecipe(id);
          if ((error as {oom?: boolean}).oom && recipe && Date.now() - (this.oomRestarts.get(id) ?? 0) > 10 * 60_000) {
            this.oomRestarts.set(id, Date.now()); this.healthFailures.set(id, 0);
            console.error(`Application ${id} ran out of memory; starting it again.`);
            await this.exclusive(async () => {
              if (this.running.get(id) !== runtime || this.entries.get(id)?.phase !== "ready") return;
              await this.relaunch(recipe, await this.placement(recipe).catch(() => ({gpu: false, reason: "no-gpu"})));
              await this.reportVRAM();
            });
            continue;
          }
        }
        this.healthFailures.set(id, failed);
        if (failed >= 3) await this.exclusive(async () => {
          if (this.running.get(id) !== runtime || this.entries.get(id)?.phase !== "ready") return;
          this.phase(id, "stopping");
          try { await this.options.engine.stop(id); this.running.delete(id); await this.reportVRAM(); this.phase(id, "error", "應用服務已中斷，請重新啟動。"); }
          catch { this.phase(id, "stopping", "無法確認容器已停止，請重試停止操作。"); }
        });
      }
      // The model service keeps the figure in memory: repeat it so a restart of that service relearns it.
      await this.reportVRAM();
    } finally { this.reconciling = false; }
  }
  async close() {
    this.closing = true;
    for (const attempt of this.attempts.values()) attempt.controller.abort();
    await Promise.allSettled([...this.attempts.values()].map(attempt => attempt.task));
    await Promise.allSettled([...this.entries.keys()].map(id => this.options.engine.stop(id)));
  }
}
