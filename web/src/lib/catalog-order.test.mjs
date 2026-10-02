import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("./catalog-order.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { orderRecipes, orderHubModels } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const recipe = (id, memory=3000) => ({ id, title: id, hf_repo: `publisher/${id}`, engine: "vllm", vram_mib: memory, ram_mib: memory, maturity: "experimental" });
test("running and usable models precede models needing memory or a different machine", () => {
  const recipes = [recipe("large"), recipe("room"), recipe("small", 1000), recipe("ready"), recipe("installed"), recipe("verified")];
  recipes[5].maturity = "verified";
  const status = { deployments: [{recipe_id:"installed", installed:true}], availability: { large:"too-large", room:"needs-room", small:"fits", ready:"ready", installed:"fits", verified:"fits" } };
  assert.deepEqual(orderRecipes(recipes, status).map(r => r.id), ["ready", "verified", "installed", "small", "room", "large"]);
  assert.equal(recipes[0].id, "large");
  status.availability.room = "fits";
  assert.ok(orderRecipes(recipes, status).findIndex(r => r.id === "room") < 5);
});
test("known HF recipes rise across loaded pages without losing or duplicating results", () => {
  const models = [
    {id:"unsupported", pipeline_tag:"fill-mask"}, {id:"check", pipeline_tag:"text-generation"},
    {id:"gated", gated:true}, {id:"publisher/ready"}, {id:"publisher/fits"}, {id:"check-next"},
  ];
  const sorted = orderHubModels(models, [recipe("ready"), recipe("fits")], {deployments:[], availability:{ready:"ready", fits:"fits"}});
  assert.deepEqual(sorted.map(m => m.id), ["publisher/ready", "publisher/fits", "check", "check-next", "unsupported", "gated"]);
  assert.equal(new Set(sorted.map(m => m.id)).size, models.length);
  assert.equal(models[0].id, "unsupported");
});
