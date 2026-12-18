import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { validPipeline, validRepo, validRevision, type PipelineSpec } from "./pipeline-spec.js";
import { validOriginal, type OriginalSpec } from "./original-spec.js";

export type Recipe = {id: string; title: string; description: string; space: string; revision: string; likes: number; license: string; ram_mib: number; disk_mib: number; vram_mib?: number; worker: "magicprompt" | "anime" | "pipeline" | "original"; runtime: string; original?: OriginalSpec; pipeline?: PipelineSpec; inspection?: {source_sha256: string; scanner: string}; validation?: {runtime: string; rounds: number; checked_at: string; fingerprint: string}};
const bundled: Recipe[] = [
  {id: "magicprompt", title: "MagicPrompt", description: "將簡短想法延伸成英文圖片生成提示詞。", space: "Gustavosta/MagicPrompt-Stable-Diffusion", revision: "a01904effa26193f162b01766f5f15a2b08187bc", likes: 2077, license: "MIT", ram_mib: 4096, disk_mib: 5120, worker: "magicprompt", runtime: "CPU"},
  {id: "anime-background", title: "Anime Remove Background", description: "上傳插畫，產生透明背景 PNG 與遮罩。", space: "skytnt/anime-remove-background", revision: "0ee865394df7f9e5500a67974839f213669fc206", likes: 533, license: "Apache-2.0", ram_mib: 4096, disk_mib: 3072, worker: "anime", runtime: "CPU"},
];
/** One validation per Space revision and launch settings. */
export const originalFingerprint = (recipe: Pick<Recipe, "space" | "revision" | "original">) => createHash("sha256").update(JSON.stringify([recipe.space, recipe.revision, recipe.original?.app_file, recipe.original?.sdk_version])).digest("hex");
const additional: Recipe[] = JSON.parse(readFileSync(new URL("../catalog-validated.json", import.meta.url), "utf8"));
const ids = new Set(bundled.map(row => row.id));
for (const row of additional) {
  const common = /^[a-z0-9][a-z0-9-]{0,55}$/.test(row.id) && !ids.has(row.id) && validRepo(row.space) && validRevision(row.revision) && !!row.validation && row.validation.rounds >= 2 && row.ram_mib === 4096 && Number.isFinite(row.disk_mib) && row.disk_mib >= 3072;
  const pipeline = row.worker === "pipeline" && validPipeline(row.pipeline) && row.validation?.runtime === "cpu-pipeline-v1" && row.validation.fingerprint === createHash("sha256").update(JSON.stringify(row.pipeline)).digest("hex");
  // An original Space runs only with the lock recorded when it passed validation.
  const original = row.worker === "original" && validOriginal(row.original, true) && row.validation?.runtime === "cpu-original-v1" && row.validation.fingerprint === originalFingerprint(row);
  if (!common || !(pipeline || original)) throw new Error("Invalid validated application catalog");
  ids.add(row.id);
}
export const catalog = [...bundled, ...additional];
export const getRecipe = (id: string) => catalog.find(app => app.id === id);
export const recipeVersion = "2";

/** GPU memory an app holds while it runs: its weights and the CUDA context. */
export const vramFor = (recipe: Recipe) => recipe.vram_mib ?? 1024;
// v2: the environment gets the GPU builds of onnxruntime and torch, so installed apps prepare again.
// An original's environment holds packages for one image variant: the CPU image prepares it again.
export const versionForRecipe = (recipe: Recipe, cpuImage = false) => recipe.original ? `original-v2${cpuImage ? "-cpu" : ""}:${createHash("sha256").update(JSON.stringify([recipe.revision, recipe.original])).digest("hex")}` : recipe.pipeline ? `pipeline-v1:${createHash("sha256").update(JSON.stringify(recipe.pipeline)).digest("hex")}` : recipeVersion;

