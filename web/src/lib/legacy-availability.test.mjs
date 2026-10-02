import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("./legacy-availability.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { legacyAvailability } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("legacy catalog uses admission plans, preserves ready models, and bounds requests", async () => {
  const recipes = ["ready", "fits", "room", "large", "disk", "error", "offline"].map(id => ({ id }));
  const status = { deployments: [{ recipe_id: "ready", ready: true }] };
  let active = 0, maximum = 0;
  const result = await legacyAvailability(status, recipes, async id => {
    assert.notEqual(id, "ready");
    maximum = Math.max(maximum, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    if (id === "error") throw new Error("unavailable");
    return { fits: id === "fits", need_mib: id === "large" ? 20000 : 3000, budget_mib: id === "offline" ? 0 : 10000, reason: id === "disk" ? "not enough free disk space" : "" };
  });
  assert.deepEqual(result, { ready: "ready", fits: "fits", room: "needs-room", large: "too-large", disk: "disk-full", error: "unavailable", offline: "unavailable" });
  assert.ok(maximum <= 4);
  assert.equal(status.deployments[0].ready, true);
});
