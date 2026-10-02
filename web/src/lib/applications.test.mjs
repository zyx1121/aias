import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = ts.transpile(readFileSync(new URL("./applications.ts", import.meta.url), "utf8"), {module: ts.ModuleKind.ESNext});
const { orderApplications, applicationBusy, applicationPage } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
test("ready applications precede HF likes and searchable local descriptions", () => {
  const apps = [{id:"popular", title:"Popular", space:"owner/popular", description:"提示詞", phase:"stopped", likes:2000}, {id:"ready", title:"Image", space:"author/segment", description:"去背", phase:"ready", likes:500}];
  assert.deepEqual(orderApplications(apps, "").map(app => app.id), ["ready", "popular"]);
  assert.deepEqual(orderApplications(apps, "去背").map(app => app.id), ["ready"]);
  assert.deepEqual(apps.map(app => app.id), ["popular", "ready"]);
  assert.equal(applicationBusy({phase:"downloading"}), true);
  assert.equal(applicationBusy({phase:"error"}), false);
  assert.equal(applicationPage("anime-background"), "/application.html?id=anime-background");
});
