/** Operator batch discovery. Inspection never executes a Space's code or dependencies; validation does, for originals. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { safeRequirement, validAppFile, validSdkVersion, type OriginalSpec } from "./original-spec.js";
import { pipelineTasks, taskDescriptions, validRepo, validRevision, type PipelineSpec, type PipelineTask } from "./pipeline-spec.js";

type Space = {id: string; sha: string; tags?: string[]; likes?: number; sdk?: string; private?: boolean; cardData?: {title?: string; license?: string; app_file?: string; suggested_hardware?: string; sdk_version?: string; short_description?: string}; siblings?: {rfilename: string}[]};
type Common = {id: string; title: string; description: string; space: string; revision: string; likes: number; license: string; ram_mib: number; disk_mib: number; runtime: "CPU"; inspection: {source_sha256: string; scanner: string}};
export type Candidate = Common & ({worker: "pipeline"; pipeline: PipelineSpec} | {worker: "original"; original: OriginalSpec});
// Licenses that allow running a Space's code for others. "other" and unknown licenses are left out.
const openLicenses = new Set(["mit", "apache-2.0", "bsd-2-clause", "bsd-3-clause", "cc-by-4.0", "cc-by-sa-4.0", "cc0-1.0", "unlicense", "mpl-2.0", "gpl-3.0", "lgpl-3.0", "agpl-3.0", "openrail"]);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const families: Record<PipelineTask, string[]> = {
  "text-classification": ["bert", "distilbert", "roberta", "xlm-roberta", "albert", "electra"],
  "fill-mask": ["bert", "distilbert", "roberta", "xlm-roberta", "albert"],
  "question-answering": ["bert", "distilbert", "roberta", "albert", "electra"],
  "image-classification": ["vit", "deit", "beit", "resnet", "convnext", "mobilenet_v2"],
  "text-generation": ["gpt2", "gpt_neo", "llama", "qwen2"],
  "summarization": ["bart", "t5", "mt5", "pegasus"], "translation": ["t5", "mt5", "marian", "m2m_100"], "text2text-generation": ["t5", "mt5", "bart"],
};
class Rejected extends Error {}
class Accepted extends Error {}
export async function scan(output: string, limit = 1000, searches = ["sentiment", "classification", "summarization", "translation", "question-answering", "fill-mask", "image-caption"]) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error("limit must be between 1 and 5000");
  mkdirSync(join(output, "http"), {recursive: true});
  const save = (file: string, value: unknown) => { const path = join(output, file); writeFileSync(path + ".tmp", JSON.stringify(value, null, 2)); renameSync(path + ".tmp", path); };
  async function get(path: string, json = true, pinned = false): Promise<any> {
    const file = join(output, "http", sha(path));
    if (pinned && existsSync(file)) { const data = readFileSync(file, "utf8"); return json ? JSON.parse(data) : data; }
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await fetch("https://huggingface.co/" + path, {signal: AbortSignal.timeout(30000), headers: {"user-agent": "AIAS-Space-Inspector/1"}});
      if ([429, 502, 503, 504].includes(response.status)) { await new Promise(resolve => setTimeout(resolve, Math.min(30000, (Number(response.headers.get("retry-after")) || 2 ** attempt) * 1000))); continue; }
      if (!response.ok) throw new Error(`Hub HTTP ${response.status}`);
      const reader = response.body!.getReader(); const chunks: Uint8Array[] = []; let length = 0;
      for (;;) { const item = await reader.read(); if (item.done) break; length += item.value.length; if (length > (path.startsWith("api/spaces?") ? 20_000_000 : 2_000_000)) { await reader.cancel(); throw new Rejected("source_too_large"); } chunks.push(item.value); }
      const data = Buffer.concat(chunks).toString("utf8");
      if (pinned) writeFileSync(file, data);
      return json ? JSON.parse(data) : data;
    }
    throw new Error("Hub temporarily unavailable");
  }
  const found = new Map<string, Space>();
  const popular = await get(`api/spaces?sort=likes&direction=-1&limit=${Math.min(limit, 500)}&full=true`) as Space[];
  for (const row of popular) found.set(row.id, row);
  for (const query of searches) {
    const rows = await get(`api/spaces?sort=likes&direction=-1&limit=100&full=true&search=${encodeURIComponent(query)}`) as Space[];
    for (const row of rows) found.set(row.id, row);
  }
  const rows = [...found.values()].sort((a,b) => (b.likes ?? 0) - (a.likes ?? 0)).slice(0, limit);
  save("discovered.json", rows);
  const modelCache = new Map<string, Promise<{pipeline: PipelineSpec; size: number; license: string}>>();
  function model(task: PipelineTask, repo: string) {
    const key = `${task}:${repo}`;
    if (!modelCache.has(key)) modelCache.set(key, (async () => {
      const info = await get(`api/models/${repo}?blobs=true`);
      if (info.private || info.gated || !validRevision(info.sha)) throw new Rejected("model_requires_access");
      const config = await get(`${repo}/resolve/${info.sha}/config.json`, true, true);
      if (config.auto_map || config.quantization_config || !families[task].includes(config.model_type)) throw new Rejected("model_architecture");
      const files = info.siblings as {rfilename: string; size?: number; lfs?: {size: number}}[];
      const safe = files.filter(row => /^(model|pytorch_model)(-[0-9]+-of-[0-9]+)?\.safetensors$/.test(row.rfilename));
      const format = safe.length ? "safetensors" as const : "pytorch" as const;
      const weights = safe.length ? safe : files.filter(row => /^pytorch_model(-[0-9]+-of-[0-9]+)?\.bin$/.test(row.rfilename));
      const size = weights.reduce((total,row) => total + (row.size ?? row.lfs?.size ?? Infinity), 0);
      if (!weights.length || !Number.isFinite(size)) throw new Rejected("weights_missing");
      if (size > 1.6 * 1024 ** 3) throw new Rejected("cpu_model_too_large");
      if (files.some(row => row.rfilename === "tokenizer_config.json")) {
        const tokenizer = await get(`${repo}/resolve/${info.sha}/tokenizer_config.json`, true, true);
        if (tokenizer.auto_map) throw new Rejected("custom_tokenizer");
      }
      const license = info.cardData?.license;
      if (typeof license !== "string" || !license) throw new Rejected("model_license_unknown");
      return {pipeline: {task, model: info.id ?? repo, revision: info.sha, weights: format}, size, license};
    })());
    return modelCache.get(key)!;
  }
  async function inspect(sources: Record<string,string>, mode = "pipeline"): Promise<{reason?: string; original?: boolean; pipeline?: {task: PipelineTask; model: string}}> {
    const script = fileURLToPath(new URL("../tools/analyze.py", import.meta.url));
    return new Promise((resolve, reject) => {
      const child = spawn(process.env.PYTHON ?? "python3", ["-I", script, mode], {stdio: ["pipe", "pipe", "pipe"]});
      let result = ""; child.stdout.on("data", data => result += data); child.stderr.resume();
      const timer = setTimeout(() => child.kill(), 10000);
      child.on("error", reject); child.on("close", code => {clearTimeout(timer); try { if (code !== 0) throw new Error("Inspector failed"); resolve(JSON.parse(result)); } catch (error) {reject(error);} });
      child.stdin.end(JSON.stringify(sources));
    });
  }
  /** A Space that no shared UI covers may still run as itself: CPU, no key, plain requirements, an open license. */
  async function original(row: Space, files: string[], sources: Record<string,string>, pipelineReason: string) {
    const card = row.cardData ?? {};
    const app = card.app_file ?? "app.py";
    if (!validSdkVersion(card.sdk_version)) throw new Rejected(pipelineReason + "+gradio_version");
    if (!validAppFile(app) || !files.includes(app)) throw new Rejected(pipelineReason + "+app_file");
    if (!openLicenses.has(String(card.license ?? "").toLowerCase())) throw new Rejected(pipelineReason + "+license");
    for (const [file, text] of Object.entries(sources)) if (file.endsWith("requirements.txt") && !text.split("\n").every(safeRequirement)) throw new Rejected(pipelineReason + "+requirements");
    const verdict = await inspect(sources, "original");
    if (!verdict.original) throw new Rejected(pipelineReason + "+" + (verdict.reason ?? "source_unrecognized"));
    const live = await get(`api/spaces/${row.id}`) as {runtime?: {stage?: string; hardware?: {current?: string}}};
    if (live.runtime?.stage !== "RUNNING" || !["cpu-basic", "cpu-upgrade"].includes(live.runtime?.hardware?.current ?? "")) throw new Rejected(pipelineReason + "+not_running_on_cpu");
    const id = row.id.split("/")[1]!.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 35).replace(/-$/, "") + "-" + sha(row.id).slice(0, 8);
    candidates.push({id, title: String(card.title || row.id.split("/")[1]).slice(0, 100), description: String(card.short_description ?? "").slice(0, 200), space: row.id, revision: row.sha, likes: row.likes ?? 0, license: String(card.license), ram_mib: 4096, disk_mib: 8192, worker: "original", runtime: "CPU", original: {app_file: app, sdk_version: card.sdk_version!}, inspection: {source_sha256: sha(JSON.stringify(sources)), scanner: "original-ast-v1"}});
    results.push({space: row.id, revision: row.sha, status: "candidate"});
  }
  const candidates: Candidate[] = []; const results: {space: string; revision: string; status: string; reason?: string}[] = [];
  async function check(row: Space) {
    try {
      if (!validRepo(row.id) || !validRevision(row.sha) || row.private) throw new Rejected("private_or_invalid");
      if (row.sdk !== "gradio") throw new Rejected("unsupported_sdk");
      // A store shown at events lists no adult content.
      if (/nsfw|porn|nud(e|ity)|hentai|erotic|18\+|\bsex/i.test([row.id, row.cardData?.title, row.cardData?.short_description, ...(row.tags ?? [])].join(" "))) throw new Rejected("adult_content");
      const files = row.siblings?.map(item => item.rfilename) ?? [];
      if (files.some(file => /(^|\/)(Dockerfile|packages.txt|pre-requirements.txt|setup.py|pyproject.toml)$/.test(file))) throw new Rejected("custom_environment");
      const python = files.filter(file => file.endsWith(".py"));
      if (!python.length || python.length > 5) throw new Rejected("custom_environment");
      const sources: Record<string,string> = {};
      for (const file of [...python, ...files.filter(file => file.endsWith("requirements.txt"))].sort()) {
        if (file.includes("..") || file.startsWith("/")) throw new Rejected("invalid_source_path");
        sources[file] = await get(`spaces/${row.id}/resolve/${row.sha}/${file.split("/").map(encodeURIComponent).join("/")}`, false, true);
      }
      const evidence = await inspect(sources);
      if (!evidence.pipeline) { await original(row, files, sources, evidence.reason ?? "source_unrecognized"); throw new Accepted(); }
      const {task, model: repo} = evidence.pipeline;
      if (!pipelineTasks.includes(task) || !validRepo(repo)) throw new Rejected("invalid_pipeline");
      const resolved = await model(task, repo);
      const id = row.id.split("/")[1]!.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 35).replace(/-$/, "") + "-" + sha(row.id).slice(0, 8);
      candidates.push({id, title: String(row.cardData?.title || row.id.split("/")[1]).slice(0, 100), description: taskDescriptions[task], space: row.id, revision: row.sha, likes: row.likes ?? 0, license: row.cardData?.license || resolved.license, ram_mib: 4096, disk_mib: Math.ceil(resolved.size / 1024 ** 2) + 3072, worker: "pipeline", runtime: "CPU", pipeline: resolved.pipeline, inspection: {source_sha256: sha(JSON.stringify(sources)), scanner: "pipeline-ast-v1"}});
      results.push({space: row.id, revision: row.sha, status: "candidate"});
    } catch (error) {
      if (!(error instanceof Accepted)) results.push({space: row.id, revision: row.sha, status: error instanceof Rejected ? "excluded" : "retry", reason: error instanceof Error ? error.message : "unknown"});
    }
    save("results.json", results); save("candidates.json", candidates.sort((a,b) => b.likes - a.likes));
    if (results.length % 25 === 0) console.log(JSON.stringify({checked: results.length, candidates: candidates.length}));
  }
  let index = 0;
  await Promise.all(Array.from({length: 3}, async () => { while (index < rows.length) await check(rows[index++]!); }));
  const counts: Record<string,number> = {};
  for (const result of results) {const key = result.reason ?? result.status; counts[key] = (counts[key] ?? 0) + 1;}
  const summary = {checked: results.length, candidates: candidates.length, generated_at: new Date().toISOString(), reasons: counts};
  save("summary.json", summary); console.log(JSON.stringify(summary)); return candidates;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await scan(process.argv[2] ?? "space-scan", Number(process.argv[3] ?? 1000));
