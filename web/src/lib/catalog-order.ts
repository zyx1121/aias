import type { HubModel, Recipe, Status } from "./api";

export const availabilityLabels: Record<string, string> = {
  ready: "已啟動", fits: "資源足夠", "needs-room": "需釋放資源",
  "too-large": "超出硬體容量", "disk-full": "磁碟空間不足", unavailable: "環境未就緒",
};
const ranks: Record<string, number> = { ready: 0, fits: 1, "needs-room": 2, "too-large": 3, "disk-full": 3, unavailable: 3 };
const officialPublishers = new Set(["Qwen", "nvidia", "meta-llama", "facebook", "mistralai", "google", "microsoft", "deepseek-ai", "stabilityai", "openai", "HuggingFaceTB", "OpenVINO"]);
export const officialRepository = (repo: string) => officialPublishers.has(repo.split("/")[0]);
const downloads = (value?: number) => Number.isFinite(value) && value! >= 0 ? value! : 0;
export function recipeRank(recipe: Recipe, status: Status | null): number {
  return ranks[status?.availability?.[recipe.id] || ""] ?? 4;
}
export function orderRecipes(recipes: Recipe[], status: Status | null): Recipe[] {
  return [...recipes].sort((a, b) => {
    const installed = (r: Recipe) => Number(status?.deployments.some(d => d.recipe_id === r.id && d.installed));
    const memory = (r: Recipe) => r.engine === "openvino" ? r.ram_mib : r.vram_mib;
    return recipeRank(a, status) - recipeRank(b, status) || Number(officialRepository(b.hf_repo)) - Number(officialRepository(a.hf_repo)) || downloads(b.downloads) - downloads(a.downloads) || Number(b.maturity === "verified") - Number(a.maturity === "verified") ||
      installed(b) - installed(a) || memory(a) - memory(b) || a.title.localeCompare(b.title);
  });
}
export function orderHubModels(models: HubModel[], recipes: Recipe[], status: Status | null): HubModel[] {
  const byRepo = new Map(recipes.map(r => [r.hf_repo, r]));
  const rank = (model: HubModel) => {
    const recipe = byRepo.get(model.id);
    if (recipe) return recipeRank(recipe, status);
    if (model.gated) return 7;
    if (model.check?.state === "unsupported") return 6;
    return hubCompatibility(model, status?.gpu?.backend === "openvino").checkable ? 4 : 5;
  };
  return [...models].sort((a, b) => rank(a) - rank(b) || Number(officialRepository(b.id)) - Number(officialRepository(a.id)) || downloads(b.downloads) - downloads(a.downloads));
}

export function hubCompatibility(model: HubModel, intel = false): { checkable: boolean; label: string } {
  const reasons: Record<string, string> = {
    "requires-license": "需先取得模型授權", "requires-openvino": "需要 OpenVINO 格式",
    "requires-nvfp4": "需要 Blackwell 與 NVFP4 配方", "unsupported-format": "尚未支援此模型格式",
    "unsupported-quantization": "尚未支援此量化格式", "unsupported-architecture": "尚未支援此模型架構",
  };
  if (model.compatibility_code && reasons[model.compatibility_code]) return { checkable: false, label: reasons[model.compatibility_code] };
  if (model.gated) return { checkable: false, label: "需先取得模型授權" };
  if (intel && !model.id.startsWith("OpenVINO/")) return { checkable: false, label: "需要 OpenVINO 格式" };
  const tasks = intel ? ["", "text-generation", "conversational"] : ["", "text-generation", "conversational", "automatic-speech-recognition", "text-to-image", "image-to-image"];
  if (tasks.includes(model.pipeline_tag || "")) return { checkable: true, label: "相容性待確認" };
  return { checkable: false, label: "此任務尚無共用配方" };
}

export function hubCandidates(models: HubModel[], recipes: Recipe[], intel = false): HubModel[] {
  const known = new Set(recipes.map(recipe => recipe.hf_repo));
  return models.filter(model => known.has(model.id) || (model.check?.state !== "unsupported" && hubCompatibility(model, intel).checkable));
}

export function compatibilityMessage(reason: string): string {
  if (reason.includes("NVFP4")) return "需要 Blackwell 與 NVFP4 配方";
  if (reason.includes("architecture is not supported")) return "尚未支援此模型架構";
  if (/quantization|AWQ|GPTQ/.test(reason)) return "尚未支援此量化格式";
  if (/access approval|gated|private/i.test(reason)) return "需先取得模型授權";
  if (/repository code|tokenizer code|custom pipeline/i.test(reason)) return "需要自訂執行環境";
  if (/OpenVINO.*incomplete/i.test(reason)) return "OpenVINO 檔案不完整";
  if (/OpenVINO/i.test(reason)) return "需要 OpenVINO 格式";
  if (/chat template/i.test(reason)) return "缺少對話格式設定";
  if (/tokenizer/i.test(reason)) return "分詞器檔案不完整";
  if (/shard|incomplete|missing|complete safetensors/i.test(reason)) return "模型檔案或格式不完整";
  if (/adapter/i.test(reason)) return "需要基礎模型與 Adapter 支援";
  if (/MLX|GGUF|format|layout/i.test(reason)) return "尚未支援此模型格式";
  if (/resource requirements/i.test(reason)) return "超出支援的資源範圍";
  if (/task is not chat/i.test(reason)) return "尚未支援此模型任務";
  if (/temporarily|rate limit|unavailable/i.test(reason)) return "暫時無法取得模型資料";
  return "相容性待確認";
}

/** The store search after the field changes: an empty field shows every model again; other edits apply on Enter. */
export function searchAfterEdit(draft: string, query: string): string {
  return draft.trim() ? query : "";
}
