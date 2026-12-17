/** Exercise shared recipes in bounded local containers before catalog promotion. */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DockerEngine } from "./engine.js";
import { originalFingerprint, type Recipe } from "./catalog.js";
import { exercise } from "./probe.js";
import { validLock } from "./original-spec.js";
import type { Candidate } from "./scan.js";
// AIAS_TEST_GPU=1 runs each app with the GPU, the way the store places it on an NVIDIA host.
const placement = process.env.AIAS_TEST_GPU === "1" ? {gpu: true} : undefined;
const fingerprint = (recipe: Extract<Candidate, {worker: "pipeline"}>) => createHash("sha256").update(JSON.stringify(recipe.pipeline)).digest("hex");

/**
 * A Space's own code is validated on its own, never shared with another Space.
 * Round 1 installs from its requirements and records a lock. Round 2 reinstalls from that lock alone,
 * the way a store user will, and restarts. Each round serves with no network and finishes one real inference.
 */
async function validateOriginal(engine: DockerEngine, candidate: Candidate, signal: AbortSignal) {
  const key = originalFingerprint(candidate);
  let recipe: Recipe = {...candidate, id: "scan-" + key.slice(0, 16)};
  const rounds: unknown[] = [];
  try {
    for (let round = 1; round <= 2; round++) {
      await engine.prepare(recipe, signal);
      if (round === 1) {
        const lock = await engine.lock(recipe.id);
        if (!validLock(lock)) throw new Error("lock is missing or invalid");
        recipe = {...recipe, original: {...recipe.original!, lock}};
      }
      const runtime = await engine.start(recipe, randomBytes(32).toString("hex"), signal, placement);
      const deadline = Date.now() + 300_000;
      while (!await engine.ready(recipe.id, runtime)) { if (Date.now() > deadline) throw new Error("startup timed out"); await new Promise(resolve => setTimeout(resolve, 1000)); }
      const base = `http://127.0.0.1:${runtime.port}`;
      if ((await fetch(base + "/")).status !== 401) throw new Error("worker authentication failed");
      const exercised = await exercise(base, {"x-aias-worker": runtime.secret}) as object;
      await engine.ready(recipe.id, runtime); // Read where the app computed, after it has run.
      rounds.push({...exercised, device: runtime.device, device_reason: runtime.reason});
      await engine.stop(recipe.id);
      if (round === 1) await engine.uninstall(recipe.id);
    }
  } finally { await engine.uninstall(recipe.id).catch(() => undefined); }
  return {recipe: {...candidate, original: recipe.original, validation: {runtime: "cpu-original-v1", rounds: 2, checked_at: new Date().toISOString(), fingerprint: key}}, rounds};
}
export async function validate(input: string, output: string, image: string) {
  const candidates = JSON.parse(readFileSync(input, "utf8")) as Candidate[];
  const engine = new DockerEngine({root: ".", image, distro: process.env.AIAS_TEST_DISTRO});
  const passed: Recipe[] = []; const results: Record<string,unknown>[] = [];
  const verified = new Map<string, NonNullable<Recipe["validation"]>>();
  const save = () => { writeFileSync(output + ".tmp", JSON.stringify(passed, null, 2)); renameSync(output + ".tmp", output); writeFileSync(output + ".results.json", JSON.stringify(results, null, 2)); };
  const signal = AbortSignal.timeout(4 * 60 * 60_000);
  await engine.ensure(signal);
  for (const candidate of candidates) {
    if (candidate.worker === "original") {
      console.log(JSON.stringify({space: candidate.space, phase: "original"}));
      try {
        const {recipe, rounds} = await validateOriginal(engine, candidate, signal);
        passed.push(recipe); results.push({space: candidate.space, status: "inference-passed", rounds});
      } catch (error) {
        results.push({space: candidate.space, status: "failed", error: error instanceof Error ? error.message : String(error), detail: (error as {detail?: string}).detail});
      }
      console.log(JSON.stringify(results.at(-1))); save(); continue;
    }
    const key = fingerprint(candidate);
    if (verified.has(key)) { passed.push({...candidate, validation: verified.get(key)!}); results.push({space: candidate.space, status: "shared-runtime-passed", fingerprint: key}); save(); continue; }
    const recipe: Recipe = {...candidate, id: "scan-" + key.slice(0, 16)};
    console.log(JSON.stringify({space: candidate.space, model: candidate.pipeline.model, phase: "download"}));
    try {
      await engine.prepare(recipe, signal);
      for (let round = 1; round <= 2; round++) {
        const runtime = await engine.start(recipe, randomBytes(32).toString("hex"), signal, placement);
        const deadline = Date.now() + 180000;
        while (!await engine.ready(recipe.id, runtime)) { if (Date.now() > deadline) throw new Error("startup timed out"); await new Promise(resolve => setTimeout(resolve, 500)); }
        const base = `http://127.0.0.1:${runtime.port}`;
        const headers = {"x-aias-worker": runtime.secret};
        if ((await fetch(base + "/")).status !== 401) throw new Error("worker authentication failed");
        const page = await (await fetch(base + "/", {headers})).text();
        if (!page.includes("gradio")) throw new Error("UI missing");
        const task = candidate.pipeline.task;
        let data: unknown[] = ["This is a wonderful application. It runs on the computer and works very well."];
        if (task === "fill-mask") data = ["The weather is [MASK] today."];
        if (task === "question-answering") data = ["The store is named AIAS. It runs on a computer.", "What is the store named?"];
        if (task === "image-classification") {
          const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC", "base64");
          const form = new FormData(); form.append("files", new Blob([png], {type: "image/png"}), "example.png");
          const upload = await fetch(base + "/gradio_api/upload", {method: "POST", headers, body: form});
          const files = await upload.json() as string[];
          data = [{path: files[0], orig_name: "example.png", meta: {_type: "gradio.FileData"}}];
        }
        const response = await fetch(base + "/gradio_api/call/predict", {method: "POST", headers: {...headers, "content-type": "application/json"}, body: JSON.stringify({data}), signal: AbortSignal.timeout(120000)});
        if (!response.ok) throw new Error(`prediction HTTP ${response.status}`);
        const event = await response.json() as {event_id: string};
        const stream = await (await fetch(base + "/gradio_api/call/predict/" + event.event_id, {headers, signal: AbortSignal.timeout(180000)})).text();
        const complete = stream.split("\n\n").find(part => part.includes("event: complete"));
        if (!complete) throw new Error("inference did not complete: " + stream.slice(0, 200));
        const result = JSON.parse(complete.split("\n").find(line => line.startsWith("data: "))!.slice(6))[0];
        if (!result || typeof result === "string" && !result.trim() || Array.isArray(result) && !result.length) throw new Error("empty inference output");
        if (["text-classification", "fill-mask", "image-classification"].includes(task) && (!Array.isArray(result) || !result.every(row => typeof row.score === "number" && Number.isFinite(row.score)))) throw new Error("invalid classification output");
        if (task === "question-answering" && (typeof result.answer !== "string" || !result.answer.trim())) throw new Error("invalid answer output");
        await engine.ready(recipe.id, runtime);
        results.push({space: candidate.space, fingerprint: key, round, status: "inference-passed", device: runtime.device, device_reason: runtime.reason, result});
        await engine.stop(recipe.id);
        console.log(JSON.stringify({space: candidate.space, round, phase: "passed"}));
      }
      const evidence = {runtime: "cpu-pipeline-v1", rounds: 2, checked_at: new Date().toISOString(), fingerprint: key};
      verified.set(key, evidence); passed.push({...candidate, validation: evidence});
    } catch (error) {
      results.push({space: candidate.space, status: "failed", error: error instanceof Error ? error.message : String(error)});
      console.log(JSON.stringify(results.at(-1)));
    } finally { await engine.uninstall(recipe.id); save(); }
  }
  console.log(JSON.stringify({candidates: candidates.length, passed: passed.length, runtimes: verified.size}));
  return {candidates: candidates.length, passed: passed.length};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await validate(process.argv[2]!, process.argv[3]!, process.argv[4] ?? "aias-apps:development");
  if (process.argv.includes("--strict") && (!result.candidates || result.passed !== result.candidates)) process.exitCode = 1;
}
