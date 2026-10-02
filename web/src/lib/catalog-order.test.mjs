import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("./catalog-order.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { orderRecipes, orderHubModels, hubCompatibility, hubCandidates } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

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

test("unchecked formats are separate from missing engines and hardware capacity", () => {
  for (const task of [undefined, "text-generation", "automatic-speech-recognition", "text-to-image", "image-to-image"]) {
    assert.deepEqual(hubCompatibility({id:"example/model",pipeline_tag:task}), {checkable:true,label:"尚未檢查"});
  }
  assert.equal(hubCompatibility({id:"example/embedding", pipeline_tag:"sentence-similarity"}).label,"此任務尚無共用配方");
  assert.equal(hubCompatibility({id:"Qwen/original"},true).label,"需要 OpenVINO 格式");
  assert.equal(hubCompatibility({id:"OpenVINO/model"},true).checkable,true);
  assert.equal(hubCompatibility({id:"OpenVINO/model", pipeline_tag:"text-to-image"},true).checkable,false);
  assert.equal(hubCompatibility({id:"example/private",gated:"auto"}).checkable,false);
});

test("candidate view handles broad HF tags and legacy Intel search without hiding curated tasks", () => {
  const models = [{id:"embedding",pipeline_tag:"feature-extraction"}, {id:"publisher/vision",pipeline_tag:"image-text-to-text"}, {id:"Qwen/new",pipeline_tag:"text-generation"}, {id:"OpenVINO/new"}, {id:"gated",gated:true}];
  assert.deepEqual(hubCandidates(models,[recipe("vision")]).map(m=>m.id),["publisher/vision","Qwen/new","OpenVINO/new"]);
  assert.deepEqual(hubCandidates(models,[],true).map(m=>m.id),["OpenVINO/new"]);
  assert.equal(models.length,5);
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


test("batch failures stay available in full browsing and leave the candidate view", () => {
  const models = [{id:"publisher/passed", check:{state:"compatible"}}, {id:"publisher/failed",pipeline_tag:"text-generation",check:{state:"unsupported"}}, {id:"publisher/retry",check:{state:"retry"}}, {id:"new"}];
  assert.deepEqual(hubCandidates(models,[recipe("passed")]).map(m=>m.id),["publisher/passed","publisher/retry","new"]);
  assert.equal(orderHubModels(models,[recipe("passed")],{deployments:[],availability:{passed:"fits"}}).at(-1).id,"publisher/failed");
  assert.equal(hubCandidates(models,[recipe("failed")]).length,4);
});
