import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = ts.transpile(readFileSync(new URL("./applications.ts", import.meta.url), "utf8"), {module: ts.ModuleKind.ESNext});
const { orderApplications, applicationBusy, applicationPage, installedItems, deviceLabel } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
test("ready applications precede HF likes and searchable local descriptions", () => {
  const apps = [{id:"popular", title:"Popular", space:"owner/popular", description:"提示詞", phase:"stopped", likes:2000}, {id:"ready", title:"Image", space:"author/segment", description:"去背", phase:"ready", likes:500}];
  assert.deepEqual(orderApplications(apps, "").map(app => app.id), ["ready", "popular"]);
  assert.deepEqual(orderApplications(apps, "去背").map(app => app.id), ["ready"]);
  assert.deepEqual(apps.map(app => app.id), ["popular", "ready"]);
  assert.equal(applicationBusy({phase:"downloading"}), true);
  assert.equal(applicationBusy({phase:"error"}), false);
  assert.equal(applicationPage("anime-background"), "/application.html?id=anime-background");
});

test("models and installed applications share ready-first ordering without uninstalled store entries", () => {
  const apps = [{id:"not-installed", phase:"stopped", installed:false}, {id:"stopped-app", phase:"stopped", installed:true}, {id:"ready-app", phase:"ready", installed:true}, {id:"loading-app", phase:"loading", installed:false}, {id:"failed-app", phase:"error", installed:false}];
  const rows = installedItems([{alias:"stopped-model", phase:"stopped"}, {alias:"ready-model", phase:"ready"}], apps);
  assert.deepEqual(rows.map(row => row.id), ["ready-model", "ready-app", "stopped-model", "stopped-app", "loading-app", "failed-app"]);
  assert.equal(rows[1].kind, "application");
});
test("a running app says GPU or CPU, and why CPU", () => {
  assert.equal(deviceLabel({phase: "ready", device: "gpu"}), "用顯示卡");
  assert.equal(deviceLabel({phase: "ready", device: "cpu", device_reason: "gpu-full"}), "用 CPU（顯示卡記憶體被模型占滿）");
  assert.equal(deviceLabel({phase: "ready", device: "cpu", device_reason: "unknown"}), "用 CPU");
  assert.equal(deviceLabel({phase: "stopped", device: "gpu"}), "");
});
