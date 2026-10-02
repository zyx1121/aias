import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("./model-launch.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { workspaceMode, workspaceModels, orderDeployments, launchProgress, jobNotifications } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const recipe = (id, capabilities = ["chat"]) => ({ id, title: id, capabilities });
const deployment = (alias, ready = true, capabilities = ["chat"]) => ({ alias, recipe_id: alias, title: alias, ready, phase: ready ? "ready" : "starting", capabilities });
const now = Date.parse("2026-10-03T00:00:00Z");
const job = (id, state = "running", offset = 0) => ({ job_id: id, alias: "model", kind: "install", state, detail: "queued", started: new Date(now - 30000 + offset).toISOString(), finished: state === "running" ? undefined : new Date(now - 10000 + offset).toISOString() });

test("ready models move first without mutating or reshuffling the remaining deployments", () => {
  const models = [deployment("a", false), deployment("b"), deployment("c", false), deployment("d")];
  assert.deepEqual(orderDeployments(models).map(d => d.alias), ["b", "d", "a", "c"]);
  assert.equal(models[0].alias, "a");
});

test("a launch opens its capability workspace before status reports the deployment", () => {
  for (const [capabilities, mode] of [[["chat"], "chat"], [["text-to-image", "image-to-image"], "image"], [["transcription"], "audio"], [["music"], "audio"]]) {
    const target = recipe("new", capabilities);
    assert.equal(workspaceMode(target), mode);
    const models = workspaceModels([deployment("existing", true, capabilities)], [target], "new", mode);
    assert.equal(models[0].alias, "new");
    assert.equal(models[0].ready, false);
    assert.equal(models[0].phase, "queued");
  }
});

test("the selected model keeps its identity through readiness and failure, without switching to another ready model", () => {
  const recipes = [recipe("new")];
  for (const phase of ["installing", "starting", "error", "stopped", "ready"]) {
    const target = { ...deployment("new", phase === "ready"), phase };
    const models = workspaceModels([deployment("existing"), target], recipes, "new", "chat");
    assert.equal(models.filter(model => model.alias === "new").length, 1);
    assert.equal(models.find(model => model.alias === "new").phase, phase);
  }
  assert.deepEqual(workspaceModels([], recipes, "new", "image"), []);
});

test("one install job follows actual runtime and loading details on both backends", () => {
  const install = job("install");
  assert.equal(launchProgress({ ...install, detail: "Preparing the vllm runtime" }), "正在準備執行環境");
  assert.equal(launchProgress({ ...install, detail: "Fetching 9 files: 44%" }), "正在下載模型檔案");
  assert.equal(launchProgress({ ...install, detail: "verifying sha256 digest" }), "正在驗證模型檔案");
  assert.equal(launchProgress({ ...install, detail: "Stopping qwen35" }), "正在釋放模型記憶體");
  assert.equal(launchProgress({ ...install, detail: "Loading weights on the Intel GPU" }), "正在將模型載入 GPU");
  assert.equal(launchProgress({ ...install, detail: "Loading weights and warming up vLLM" }), "正在載入模型並暖機");
  assert.equal(launchProgress({ ...install, detail: "Container aias-model Started" }, {phase: "starting"}), "正在啟動推論服務");
  assert.equal(launchProgress(job("done", "done"), deployment("model")), "已準備完成");
});

test("completion notices require current readiness and disappear after stop, dismiss, or expiry", () => {
  const done = job("done", "done");
  const ready = [deployment("model")];
  const visible = (jobs, models = ready, dismissed = new Set(), time = now) => jobNotifications(jobs, models, dismissed, time).map(j => j.job_id);
  assert.deepEqual(visible([done]), ["done"]);
  assert.deepEqual(visible([done], [deployment("model", false)]), []);
  assert.deepEqual(visible([done], ready, new Set(["done"])), []);
  assert.deepEqual(visible([done], ready, new Set(), now + 600000), []);
  assert.deepEqual(visible([done, { ...job("stop", "done", 1000), kind: "stop" }]), []);
  assert.deepEqual(visible([done, job("new-start", "running", 1000)]), ["new-start"]);
  assert.deepEqual(visible([job("failed", "error")], [deployment("model", false)]), ["failed"]);
  assert.deepEqual(visible([{ ...job("generate"), kind: "generate-image" }]), ["generate"]);
});
