/** Exercise shared recipes in bounded local containers before catalog promotion. */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DockerEngine } from "./engine.js";
import type { Recipe } from "./catalog.js";
import type { Candidate } from "./scan.js";
const fingerprint = (recipe: Candidate) => createHash("sha256").update(JSON.stringify(recipe.pipeline)).digest("hex");
export async function validate(input: string, output: string, image: string) {
  const candidates = JSON.parse(readFileSync(input, "utf8")) as Candidate[];
  const engine = new DockerEngine({root: ".", image, distro: process.env.AIAS_TEST_DISTRO});
  const passed: Recipe[] = []; const results: Record<string,unknown>[] = [];
  const verified = new Map<string, NonNullable<Recipe["validation"]>>();
  const save = () => { writeFileSync(output + ".tmp", JSON.stringify(passed, null, 2)); renameSync(output + ".tmp", output); writeFileSync(output + ".results.json", JSON.stringify(results, null, 2)); };
  const signal = AbortSignal.timeout(4 * 60 * 60_000);
  await engine.ensure(signal);
  for (const candidate of candidates) {
    const key = fingerprint(candidate);
    if (verified.has(key)) { passed.push({...candidate, validation: verified.get(key)!}); results.push({space: candidate.space, status: "shared-runtime-passed", fingerprint: key}); save(); continue; }
    const recipe: Recipe = {...candidate, id: "scan-" + key.slice(0, 16)};
    console.log(JSON.stringify({space: candidate.space, model: candidate.pipeline.model, phase: "download"}));
    try {
      await engine.prepare(recipe, signal);
      for (let round = 1; round <= 2; round++) {
        const runtime = await engine.start(recipe, randomBytes(32).toString("hex"), signal);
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
        results.push({space: candidate.space, fingerprint: key, round, status: "inference-passed", result});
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
