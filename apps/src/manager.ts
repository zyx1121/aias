import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { freemem, totalmem } from "node:os";
import { catalog, getRecipe, versionForRecipe, vramFor, type Recipe } from "./catalog.js";
import type { Engine, Placement, Runtime } from "./engine.js";

export type Phase = "stopped" | "preparing" | "dependencies" | "downloading" | "loading" | "ready" | "stopping" | "error";
export type Entry = {id: string; installed: boolean; desired: boolean; phase: Phase; error?: string; version?: string; finished?: number};
export type ModelState = {gpu?: {backend?: string; shared_memory?: boolean; memory_total_mib?: number; memory_free_mib?: number}; gpu_error?: string; budget_mib?: number; deployments: {alias: string; ram_mib: number; vram_mib?: number; phase: string}[]; jobs?: {kind: string; state: string}[]};
export type Options = {state: string; engine: Engine; modelState: () => Promise<ModelState>; hostMemory?: () => {total: number; free: number};
  /** Applications may use the model service's NVIDIA GPU. An Intel GPU (shared memory) is never given to them. */ gpu?: boolean;
  /** The gateway runs the CPU application image: installed originals keep packages for that image only. */ cpuImage?: boolean;
  /** Tell the model service how much GPU memory applications hold (mib) and how much of it idle, ready ones could give back now (idle), so it plans around them. */ reportVRAM?: (mib: number, idle: number) => Promise<void>};
const mib = 1024 * 1024;
/** A lost app is started again after 30 s, then 60 s, 120 s and so on, at most every 10 minutes, 8 times. */
const lostRetryMs = 30_000;
const lostRetries = 8;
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
  /** Apps the person wants running whose container was lost (a Docker restart): when to try again and how often it failed. */
  private lost = new Map<string, {next: number; tries: number}>();
  /** Why each running app was started on CPU, when the store chose CPU for it. */
  private placed = new Map<string, string | undefined>();
  private returnFailures = new Map<string, number>();
  /** No app returns to the GPU before this time: a model is about to take the memory, or the model service just restarted. */
  private holdReturns = 0;
  /** The app whose GPU requests run now. One GPU app computes at a time; the others wait in order. */
  private turn?: {id: string; active: number; idle?: ReturnType<typeof setTimeout>};
  private waiting: {id: string; admit: () => void}[] = [];
  /** When each app last had the GPU turn: the least recently used apps yield first. */
  private lastGPU = new Map<string, number>();
  constructor(readonly options: Options) {
    mkdirSync(options.state, {recursive: true});
    const file = join(options.state, "applications.json");
    if (existsSync(file)) for (const row of JSON.parse(readFileSync(file, "utf8")) as Entry[]) if (getRecipe(row.id)) this.entries.set(row.id, {...row, phase: row.desired || activePhases.has(row.phase) ? "stopping" : "stopped"});
  }
  list() {
    return catalog.map(recipe => {
      const runtime = this.running.get(recipe.id);
      return {...recipe, ...(this.entries.get(recipe.id) ?? {phase: "stopped", installed: false}), active_requests: runtime?.active ?? 0,
        ...(runtime?.device ? {device: runtime.device, ...(runtime.reason ? {device_reason: runtime.reason} : {})} : {})};
    });
  }
  /** GPU memory held by running applications that were given the GPU and did not report computing on CPU. */
  gpuReservation(except?: string) { return [...this.running].filter(([id, runtime]) => id !== except && runtime.gpu && runtime.device !== "cpu").reduce((sum, [id]) => sum + vramFor(getRecipe(id)!), 0); }
  /** GPU apps yieldGPU can move to CPU now: idle and ready. One that serves a request or is still loading keeps the GPU. */
  private yieldable() { return [...this.running].filter(([id, runtime]) => getRecipe(id) && runtime.gpu && runtime.device !== "cpu" && runtime.active === 0 && this.entries.get(id)?.phase === "ready"); }
  /** GPU memory yieldGPU could give back now. */
  idleGPUReservation() { return this.yieldable().reduce((sum, [id]) => sum + vramFor(getRecipe(id)!), 0); }
  /** Send the model service the current figures. Call it before a plan: which apps are idle changes with every request. */
  async reportVRAM() { await (this.options.reportVRAM?.(this.gpuReservation(), Math.min(this.idleGPUReservation(), this.gpuReservation())) ?? Promise.resolve()).catch(error => { this.holdReturns = Date.now() + 3 * 60_000; console.error("Application GPU memory report failed:", error instanceof Error ? error.message : error); }); }
  /**
   * Give the GPU back to a model: restart idle GPU applications on CPU (reason gpu-full), the least
   * recently used first, until they free at least `need` MiB. Without `need`, every idle one moves.
   * Runs inside exclusive(). An app serving a request keeps the GPU. Returns the MiB freed.
   */
  async yieldGPU(need = Infinity) {
    const idle = this.yieldable()
      .sort(([a], [b]) => (this.lastGPU.get(a) ?? 0) - (this.lastGPU.get(b) ?? 0));
    let freed = 0;
    for (const [id, runtime] of idle) {
      if (freed >= need) break;
      if (this.running.get(id) !== runtime || runtime.active > 0) continue;
      const recipe = getRecipe(id)!;
      await this.relaunch(recipe, {gpu: false, reason: "gpu-full"});
      freed += vramFor(recipe);
    }
    // The model service marks the model starting only once its start job runs: until then its memory does not show.
    this.holdReturns = Date.now() + 3 * 60_000;
    await this.reportVRAM();
    return freed;
  }
  /** Start a running app again in place, with the given placement. Runs inside exclusive(). */
  private async relaunch(recipe: Recipe, placement: Placement): Promise<boolean> {
    const id = recipe.id;
    this.phase(id, "loading");
    try {
      await this.options.engine.stop(id); this.running.delete(id);
      const next = await this.options.engine.start(recipe, randomBytes(32).toString("hex"), AbortSignal.timeout(5 * 60_000), placement); this.running.set(id, next); this.placed.set(id, placement.gpu ? undefined : placement.reason);
      const deadline = Date.now() + 5 * 60_000;
      while (!await this.options.engine.ready(id, next)) { if (Date.now() > deadline) throw new Error("載入應用逾時，請重試。"); await new Promise(resolve => setTimeout(resolve, 500)); }
      this.phase(id, "ready"); return true;
    } catch (error) {
      await this.options.engine.stop(id).catch(() => {}); this.running.delete(id);
      this.phase(id, "error", error instanceof Error ? error.message : "應用重新啟動失敗，請重試。"); return false;
    }
  }
  /**
   * Apps moved to CPU because models held the GPU (gpu-full) go back once the memory is free again,
   * for example after the model that took it stops. Only idle apps move. A failed GPU start falls
   * back to CPU, so the move never leaves a working app broken.
   */
  async returnToGPU() {
    for (const [id, runtime] of [...this.running]) {
      if (Date.now() < this.holdReturns || Date.now() - (this.returnFailures.get(id) ?? 0) < 10 * 60_000) continue;
      // Not while an app computes on the GPU: its burst shows as used memory only for that moment.
      if (this.turn || runtime.gpu || this.placed.get(id) !== "gpu-full" || runtime.active > 0 || this.entries.get(id)?.phase !== "ready") continue;
      await this.exclusive(async () => {
        const recipe = getRecipe(id);
        if (this.closing || !recipe || Date.now() < this.holdReturns || this.running.get(id) !== runtime || runtime.active > 0 || this.entries.get(id)?.phase !== "ready") return;
        const state = await this.options.modelState().catch(error => { this.holdReturns = Date.now() + 3 * 60_000; throw error; });
        // A start or install job has not placed its model yet: its memory does not show.
        if (state.jobs?.some(job => job.state === "running" && (job.kind === "start" || job.kind === "install"))) return;
        if (!(await this.placement(recipe, state)).gpu) return;
        console.error(`Application ${id} returns to the GPU.`);
        try {
          if (await this.relaunch(recipe, {gpu: true})) return;
          this.returnFailures.set(id, Date.now());
          await this.relaunch(recipe, {gpu: false, reason: "gpu-full"});
        } finally { await this.reportVRAM(); }
      }).catch(error => console.error(`Application ${id} could not return to the GPU:`, error instanceof Error ? error.message : error));
    }
  }
  /** Computes on the GPU now: given the GPU and not reporting CPU. */
  private onGPU(id: string) { const runtime = this.running.get(id); return runtime?.gpu === true && runtime.device !== "cpu"; }
  /**
   * Wait for the GPU turn before a request reaches a GPU app. A burst (a large picture) needs far more
   * memory than an app's reservation, and two at once would push a model out of video memory. The turn
   * belongs to an app, not a request: a Gradio call is a join POST and then a result stream, and the
   * turn stays with the app until it has had no request for a moment. Returns the release function.
   */
  async gpuTurn(id: string, signal: AbortSignal, limit = 10 * 60_000): Promise<() => void> {
    if (!this.onGPU(id)) return () => {};
    if (this.turn && this.turn.id !== id) {
      const queued = Date.now();
      await new Promise<void>((resolve, reject) => {
        const waiter = {id, admit: () => { clearTimeout(timer); signal.removeEventListener("abort", leave); resolve(); }};
        const leave = () => { clearTimeout(timer); this.waiting = this.waiting.filter(row => row !== waiter); reject(new Error(signal.aborted ? "已取消。" : "顯示卡忙碌中，請稍後再試。")); };
        const timer = setTimeout(leave, limit);
        signal.addEventListener("abort", leave, {once: true});
        this.waiting.push(waiter);
      });
      console.error(`Application ${id} waited ${Date.now() - queued} ms for the GPU.`);
    }
    if (!this.turn) this.turn = {id, active: 0};
    const turn = this.turn;
    this.lastGPU.set(id, Date.now());
    clearTimeout(turn.idle); turn.active++;
    let released = false;
    return () => {
      if (released) return; released = true;
      if (--turn.active > 0 || this.turn !== turn) return;
      turn.idle = setTimeout(() => { if (turn.active === 0 && this.turn === turn) this.pass(); }, 2000);
    };
  }
  /** Hand the GPU turn to the app that waited longest, with every request it has waiting. */
  private pass() {
    this.turn = undefined;
    const next = this.waiting[0]; if (!next) return;
    this.turn = {id: next.id, active: 0};
    for (const waiter of this.waiting.filter(row => row.id === next.id)) { this.waiting = this.waiting.filter(row => row !== waiter); waiter.admit(); }
    // The admitted requests take the turn now; if they all left already, it moves on.
    const turn = this.turn;
    turn.idle = setTimeout(() => { if (turn.active === 0 && this.turn === turn) this.pass(); }, 2000);
  }
  /** GPU when the host has one and the app's memory fits beside the models; otherwise CPU, with the reason. */
  async placement(recipe: Recipe, known?: ModelState): Promise<Placement> {
    if (vramFor(recipe) === 0) return {gpu: false, reason: "no-framework"};
    if (!this.options.gpu) return {gpu: false, reason: "no-gpu"};
    const state = known ?? await this.options.modelState();
    if (state.gpu_error || !state.gpu?.memory_total_mib || state.gpu.shared_memory) return {gpu: false, reason: "no-gpu"};
    const models = state.deployments.filter(row => ["installing", "starting", "ready", "stopping", "unhealthy"].includes(row.phase)).reduce((sum, row) => sum + (row.vram_mib ?? 0), 0);
    const budget = state.budget_mib ?? state.gpu.memory_total_mib - 1536;
    // The measured free memory as well: a model still loading or another program may hold more than the plan counts.
    const measured = state.gpu.memory_free_mib === undefined || state.gpu.memory_free_mib >= vramFor(recipe) + 512;
    return measured && models + this.gpuReservation(recipe.id) + vramFor(recipe) <= budget ? {gpu: true} : {gpu: false, reason: "gpu-full"};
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
      const installed = prior?.installed === true && prior.version === versionForRecipe(recipe, this.options.cpuImage);
      const pendingDisk = catalog.filter(item => ["preparing", "dependencies", "downloading"].includes(this.entries.get(item.id)?.phase ?? "")).reduce((sum, item) => sum + item.disk_mib, 0);
      const disk = statfsSync(this.options.state);
      if (disk.bavail * disk.bsize < ((installed ? 512 : recipe.disk_mib) + pendingDisk + 2048) * mib) throw new Error("磁碟空間不足。");
      const entry: Entry = {id, installed, desired: true, phase: "preparing", version: versionForRecipe(recipe, this.options.cpuImage)}; this.entries.set(id, entry); this.save();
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
    const placement = await this.placement(recipe);
    const runtime = await this.options.engine.start(recipe, randomBytes(32).toString("hex"), signal, placement); this.running.set(id, runtime); this.placed.set(id, placement.gpu ? undefined : placement.reason);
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
          if (this.entries.get(id)?.desired) this.lost.set(id, {next: Date.now() + lostRetryMs, tries: 0});
          try { await this.options.engine.stop(id); this.running.delete(id); await this.reportVRAM(); this.phase(id, "error", "應用服務已中斷，正在重新啟動。"); }
          catch { this.phase(id, "stopping", "無法確認容器已停止，請重試停止操作。"); }
        });
      }
      await this.relaunchLost();
      await this.returnToGPU();
      // The model service keeps the figure in memory: repeat it so a restart of that service relearns it.
      await this.reportVRAM();
    } finally { this.reconciling = false; }
  }
  /**
   * Start lost apps again, waiting longer after each failure, until one is ready or the person
   * stops it. A container that could not be confirmed stopped is stopped first.
   */
  private async relaunchLost() {
    for (const [id, retry] of this.lost) {
      const row = this.entries.get(id);
      if (!row?.desired || !row.installed || row.phase === "ready") { this.lost.delete(id); continue; }
      if (Date.now() < retry.next || (row.phase !== "error" && row.phase !== "stopping")) continue;
      if (retry.tries >= lostRetries) { this.lost.delete(id); this.phase(id, row.phase, "應用服務已中斷，請重新啟動。"); continue; }
      retry.tries++; retry.next = Date.now() + Math.min(lostRetryMs * 2 ** retry.tries, 10 * 60_000);
      try {
        if (row.phase === "stopping") await this.exclusive(async () => {
          if (this.entries.get(id)?.phase !== "stopping" || !this.entries.get(id)?.desired) return;
          await this.options.engine.stop(id); this.running.delete(id); await this.reportVRAM(); this.phase(id, "error", "應用服務已中斷，正在重新啟動。");
        });
        if (this.entries.get(id)?.phase === "error") { console.error(`Application ${id} lost its container; starting it again (try ${retry.tries}).`); await this.start(id); }
      } catch (error) { if (this.entries.get(id)?.phase === "error") this.phase(id, "error", error instanceof Error ? error.message : "請稍後重試啟動。"); }
    }
  }
  async close() {
    this.closing = true;
    for (const attempt of this.attempts.values()) attempt.controller.abort();
    await Promise.allSettled([...this.attempts.values()].map(attempt => attempt.task));
    await Promise.allSettled([...this.entries.keys()].map(id => this.options.engine.stop(id)));
  }
}
