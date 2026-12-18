import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppManager, type ModelState } from "./manager.js";
import type { Engine } from "./engine.js";

async function until(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(check());
}

function fixture(t: {after: (fn: () => Promise<void>) => void}) {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  let healthy = true; let budget = 65536; let free = 65536;
  const models: ModelState = {gpu: {backend: "openvino"}, deployments: []};
  const engine: Engine = {
    memoryBudget: async () => budget,
    ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret) => ({port: 12345, secret, active: 0}),
    stop: async () => {}, uninstall: async () => {}, ready: async () => healthy,
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free})});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  return {state, manager, engine, models, budget: (value: number) => {budget = value;}, free: (value: number) => {free = value;}, healthy: (value: boolean) => {healthy = value;}};
}

test("concurrent starts reserve resources before installation and retain native model capacity", async t => {
  const f = fixture(t); f.budget(8192);
  f.engine.prepare = async (_recipe, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), {once: true}));
  f.models.deployments.push({alias: "native", ram_mib: 16000, phase: "ready"});
  await f.manager.restore();
  const results = await Promise.allSettled([f.manager.start("magicprompt"), f.manager.start("anime-background")]);
  assert.equal(results[0]!.status, "fulfilled");
  assert.equal(results[1]!.status, "rejected");
  assert.equal(f.manager.reservation(), 4096);
  assert.equal(await f.manager.memoryFits(1024, undefined, [], "model"), true);
  f.free(4000);
  assert.equal(await f.manager.memoryFits(1024, undefined, [], "model"), false);
  await f.manager.stop("magicprompt");
  assert.equal(f.manager.reservation(), 0);
  assert.equal(f.manager.running.size, 0);
  assert.equal(f.models.deployments[0]!.phase, "ready");
});

test("cancelled preparation cannot later become ready and a retry remains usable", async t => {
  const f = fixture(t); let preparations = 0;
  f.engine.prepare = async (_recipe, signal) => {
    preparations++;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 500);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("cancelled")); }, {once: true});
    });
  };
  await f.manager.restore(); await f.manager.start("magicprompt");
  await until(() => preparations === 1);
  await f.manager.stop("magicprompt");
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "stopped");
  assert.equal(f.manager.entries.get("magicprompt")!.installed, false);
  await f.manager.start("magicprompt");
  await until(() => f.manager.entries.get("magicprompt")!.phase === "ready");
  assert.equal(preparations, 2);
  f.manager.running.get("magicprompt")!.active = 1;
  await assert.rejects(f.manager.stop("magicprompt"), /正在處理請求/);
  f.manager.running.get("magicprompt")!.active = 0;
});

test("health failure keeps a reservation until container cleanup is confirmed", async t => {
  const f = fixture(t); await f.manager.restore(); await f.manager.start("magicprompt");
  await until(() => f.manager.entries.get("magicprompt")!.phase === "ready");
  f.healthy(false);
  f.engine.stop = async () => {throw new Error("daemon unavailable");};
  for (let i = 0; i < 3; i++) await f.manager.reconcile();
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "stopping");
  assert.equal(f.manager.reservation(), 4096);
  f.engine.stop = async () => {};
  await f.manager.stop("magicprompt", true);
  assert.equal(f.manager.reservation(), 0);
  assert.equal(f.manager.entries.has("magicprompt"), false);
});

test("an app whose container was lost starts again by itself once Docker answers", async t => {
  const f = fixture(t); await f.manager.restore(); await f.manager.start("magicprompt");
  await until(() => f.manager.entries.get("magicprompt")!.phase === "ready");
  const now = Date.now; let clock = now(); Date.now = () => clock; t.after(() => { Date.now = now; });
  f.healthy(false);
  f.engine.stop = async () => {throw new Error("daemon unavailable");};
  for (let i = 0; i < 3; i++) await f.manager.reconcile();
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "stopping");
  // Docker is back, but the retry waits for its time.
  f.engine.stop = async () => {}; f.healthy(true);
  await f.manager.reconcile();
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "stopping");
  clock += 31_000; await f.manager.reconcile();
  await until(() => f.manager.entries.get("magicprompt")!.phase === "ready");
  assert.equal(f.manager.entries.get("magicprompt")!.desired, true);
  await f.manager.reconcile();
  // A person's stop ends the retries.
  f.healthy(false);
  for (let i = 0; i < 3; i++) await f.manager.reconcile();
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "error");
  await f.manager.stop("magicprompt");
  clock += 31_000; await f.manager.reconcile();
  assert.equal(f.manager.entries.get("magicprompt")!.phase, "stopped");
});

test("restart removes owned stale containers before accepting starts and preserves desired state", async t => {
  const f = fixture(t);
  writeFileSync(join(f.state, "applications.json"), JSON.stringify([{id: "magicprompt", desired: true, installed: true, version: "2", phase: "ready"}]));
  const restored = new AppManager(f.manager.options);
  let release!: () => void; let stops = 0;
  let dependencyChecks = 0;
  f.engine.memoryBudget = async () => { if (++dependencyChecks === 1) throw new Error("Docker is starting"); return 65536; };
  f.engine.stop = async () => { if (++stops === 1) await new Promise<void>(resolve => {release = resolve;}); };
  const restoring = restored.restore();
  assert.equal(restored.reservation(), 4096);
  await assert.rejects(restored.start("anime-background"), /正在恢復應用狀態/);
  await until(() => !!release);
  release(); await restoring;
  await until(() => restored.entries.get("magicprompt")!.phase === "ready");
  assert.equal(restored.entries.get("magicprompt")!.desired, true);
  await restored.close();
  await assert.rejects(restored.start("anime-background"), /重新啟動/);
});

test("an app gets the GPU when it fits beside the models, else CPU with the reason, and its memory is reported", async t => {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240}, budget_mib: 8704, deployments: [{alias: "qwen35", ram_mib: 8192, vram_mib: 4608, phase: "ready"}]};
  const placements: Record<string, boolean> = {}; const reports: number[] = [];
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (recipe, secret, _signal, placement) => { placements[recipe.id] = placement!.gpu; return {port: 12345, secret, active: 0, gpu: placement!.gpu}; },
    stop: async () => {}, uninstall: async () => {}, ready: async () => true,
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true, reportVRAM: async mib => { reports.push(mib); }});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  await manager.restore();
  await manager.start("magicprompt"); await until(() => manager.entries.get("magicprompt")?.phase === "ready");
  assert.equal(placements.magicprompt, true);
  assert.equal(reports.at(-1), 1024);
  models.deployments[0]!.vram_mib = 7000;
  await manager.start("anime-background"); await until(() => manager.entries.get("anime-background")?.phase === "ready");
  assert.equal(placements["anime-background"], false);
  assert.deepEqual(await manager.placement({...manager.list().find(app => app.id === "anime-background")!, source: undefined} as never), {gpu: false, reason: "gpu-full"});
  await manager.stop("magicprompt");
  assert.equal(reports.at(-1), 0);
});

test("an app given the GPU that computes on CPU holds no GPU memory", async t => {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240}, budget_mib: 8704, deployments: []};
  const reports: number[] = [];
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret, _signal, placement) => ({port: 12345, secret, active: 0, gpu: placement!.gpu}),
    stop: async () => {}, uninstall: async () => {}, ready: async (_id, runtime) => { Object.assign(runtime, {device: "cpu", reason: "app-chose-cpu"}); return true; },
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true, reportVRAM: async mib => { reports.push(mib); }});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  await manager.restore();
  await manager.start("magicprompt"); await until(() => manager.entries.get("magicprompt")?.phase === "ready");
  await until(() => reports.at(-1) === 0);
  assert.equal(manager.gpuReservation(), 0);
});

test("idle GPU apps move to CPU when a model needs the room", async t => {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240}, budget_mib: 8704, deployments: []};
  const reports: number[] = []; const placements: boolean[] = [];
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret, _signal, placement) => { placements.push(placement!.gpu); return {port: 12345, secret, active: 0, gpu: placement!.gpu}; },
    stop: async () => {}, uninstall: async () => {}, ready: async (_id, runtime) => { Object.assign(runtime, runtime.gpu ? {device: "gpu"} : {device: "cpu", reason: "gpu-full"}); return true; },
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true, reportVRAM: async mib => { reports.push(mib); }});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  await manager.restore();
  await manager.start("magicprompt"); await until(() => manager.entries.get("magicprompt")?.phase === "ready");
  assert.equal(manager.gpuReservation(), 1024);
  await manager.exclusive(() => manager.yieldGPU());
  assert.deepEqual(placements, [true, false]);
  assert.equal(manager.entries.get("magicprompt")?.phase, "ready");
  assert.equal(manager.list().find(app => app.id === "magicprompt")?.device_reason, "gpu-full");
  assert.equal(reports.at(-1), 0);
});

test("an app killed for running out of memory starts again by itself", async t => {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240}, budget_mib: 8704, deployments: []};
  let starts = 0; let dead = false;
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret, _signal, placement) => { starts++; dead = false; return {port: 12345, secret, active: 0, gpu: placement!.gpu}; },
    stop: async () => {}, uninstall: async () => {},
    ready: async () => { if (dead) throw Object.assign(new Error("gone"), {oom: true}); return true; },
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  await manager.restore();
  await manager.start("magicprompt"); await until(() => manager.entries.get("magicprompt")?.phase === "ready");
  dead = true;
  await manager.reconcile();
  assert.equal(starts, 2);
  assert.equal(manager.entries.get("magicprompt")?.phase, "ready");
  dead = true;
  await manager.reconcile();
  assert.equal(manager.entries.get("magicprompt")?.phase, "error");
});

function gpuFixture(t: {after: (fn: () => Promise<void>) => void}) {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240, memory_free_mib: 9000}, budget_mib: 8704, deployments: []};
  const placements: boolean[] = []; let failGPU = false;
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret, _signal, placement) => {
      placements.push(placement!.gpu);
      if (placement!.gpu && failGPU) throw new Error("no CUDA");
      return {port: 12345, secret, active: 0, gpu: placement!.gpu};
    },
    stop: async () => {}, uninstall: async () => {},
    ready: async (_id, runtime) => { Object.assign(runtime, runtime.gpu ? {device: "gpu"} : {device: "cpu", reason: "gpu-full"}); return true; },
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  return {manager, models, placements, failGPU: (value: boolean) => { failGPU = value; }};
}

test("an app moved to CPU for a model returns to the GPU when the model stops", async t => {
  const f = gpuFixture(t);
  f.models.deployments.push({alias: "big", ram_mib: 1024, vram_mib: 8000, phase: "ready"});
  await f.manager.restore();
  await f.manager.start("magicprompt"); await until(() => f.manager.entries.get("magicprompt")?.phase === "ready");
  assert.deepEqual(f.placements, [false]);
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [false], "the model still holds the GPU");
  // A busy app keeps running where it is.
  f.models.deployments.length = 0;
  f.manager.running.get("magicprompt")!.active = 1;
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [false]);
  // A model whose start job has not placed it yet holds the memory too.
  f.manager.running.get("magicprompt")!.active = 0;
  f.models.jobs = [{kind: "start", state: "running"}];
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [false]);
  f.models.jobs = [];
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [false, true]);
  assert.equal(f.manager.list().find(app => app.id === "magicprompt")?.device, "gpu");
  assert.equal(f.manager.gpuReservation(), 1024);
});

test("an app the user or the app itself put on CPU stays there", async t => {
  const f = gpuFixture(t);
  f.models.gpu!.memory_free_mib = 300;
  await f.manager.restore();
  await f.manager.start("magicprompt"); await until(() => f.manager.entries.get("magicprompt")?.phase === "ready");
  assert.deepEqual(f.placements, [false], "measured free memory too small");
  f.models.gpu!.memory_free_mib = 9000;
  f.failGPU(true);
  await f.manager.reconcile();
  // The GPU start failed: the app runs on CPU again rather than breaking.
  assert.deepEqual(f.placements, [false, true, false]);
  assert.equal(f.manager.entries.get("magicprompt")?.phase, "ready");
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [false, true, false], "no new attempt for a while");
});

test("GPU apps take turns: a second app waits until the first has finished", async t => {
  const f = gpuFixture(t);
  await f.manager.restore();
  await f.manager.start("magicprompt"); await f.manager.start("anime-background");
  await until(() => f.manager.entries.get("magicprompt")?.phase === "ready" && f.manager.entries.get("anime-background")?.phase === "ready");
  const never = new AbortController().signal;
  const first = await f.manager.gpuTurn("magicprompt", never);
  // The same app's result stream joins its turn at once.
  const stream = await f.manager.gpuTurn("magicprompt", never);
  let admitted = false;
  const second = f.manager.gpuTurn("anime-background", never).then(release => { admitted = true; return release; });
  const leaving = new AbortController();
  const gone = f.manager.gpuTurn("anime-background", leaving.signal);
  leaving.abort();
  await assert.rejects(gone);
  first(); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(admitted, false, "the first app still streams its result");
  stream();
  await new Promise(resolve => setTimeout(resolve, 2300));
  assert.equal(admitted, true);
  (await second)();
  await assert.rejects(f.manager.gpuTurn("magicprompt", never, 50), /顯示卡忙碌中/);
});

test("apps that just yielded the GPU stay on CPU while the model starts", async t => {
  const f = gpuFixture(t);
  await f.manager.restore();
  await f.manager.start("magicprompt"); await until(() => f.manager.entries.get("magicprompt")?.phase === "ready");
  await f.manager.exclusive(() => f.manager.yieldGPU());
  assert.deepEqual(f.placements, [true, false]);
  // The model service has not marked the model starting yet: the memory looks free.
  await f.manager.reconcile();
  assert.deepEqual(f.placements, [true, false]);
});

test("a model takes only as many idle apps as it needs, least recently used first", async t => {
  const f = gpuFixture(t);
  await f.manager.restore();
  for (const id of ["magicprompt", "anime-background", "prompt-extend-fc1b2245"]) {
    await f.manager.start(id); await until(() => f.manager.entries.get(id)?.phase === "ready");
  }
  assert.equal(f.manager.gpuReservation(), 3072);
  // magicprompt and prompt-extend computed recently; anime-background never did.
  (await f.manager.gpuTurn("magicprompt", new AbortController().signal))();
  await new Promise(resolve => setTimeout(resolve, 5));
  (await f.manager.gpuTurn("prompt-extend-fc1b2245", new AbortController().signal, 5000))();
  const freed = await f.manager.exclusive(() => f.manager.yieldGPU(1500));
  assert.equal(freed, 2048);
  const device = (id: string) => f.manager.list().find(app => app.id === id)?.device_reason;
  assert.equal(device("anime-background"), "gpu-full");
  assert.equal(device("magicprompt"), "gpu-full");
  assert.equal(device("prompt-extend-fc1b2245"), undefined);
  assert.equal(f.manager.gpuReservation(), 1024);
});

test("the model service hears how much GPU memory idle apps can give back", async t => {
  const state = mkdtempSync(join(process.cwd(), ".aias-manager-test-"));
  const models: ModelState = {gpu: {memory_total_mib: 10240}, budget_mib: 8704, deployments: []};
  const reports: [number, number][] = [];
  const engine: Engine = {
    memoryBudget: async () => 65536, ensure: async () => {}, prepare: async () => {},
    start: async (_recipe, secret, _signal, placement) => ({port: 12345, secret, active: 0, gpu: placement!.gpu}),
    stop: async () => {}, uninstall: async () => {}, ready: async (_id, runtime) => { Object.assign(runtime, {device: "gpu"}); return true; },
  };
  const manager = new AppManager({state, engine, modelState: async () => models, hostMemory: () => ({total: 65536, free: 65536}), gpu: true, reportVRAM: async (mib, idle) => { reports.push([mib, idle]); }});
  t.after(async () => { await manager.close(); rmSync(state, {recursive: true, force: true}); });
  await manager.restore();
  await manager.start("magicprompt"); await until(() => manager.entries.get("magicprompt")?.phase === "ready");
  await until(() => reports.at(-1)?.[0] === 1024);
  await manager.reportVRAM();
  assert.deepEqual(reports.at(-1), [1024, 1024]);
  // Serving a request: it keeps the GPU, so a plan must not count it as freeable.
  manager.running.get("magicprompt")!.active = 1;
  await manager.reportVRAM();
  assert.deepEqual(reports.at(-1), [1024, 0]);
  assert.equal(await manager.exclusive(() => manager.yieldGPU()), 0);
  manager.running.get("magicprompt")!.active = 0;
});
