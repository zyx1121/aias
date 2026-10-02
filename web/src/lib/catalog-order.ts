import type { HubModel, Recipe, Status } from "./api";

export const availabilityLabels: Record<string, string> = {
  ready: "已啟動", fits: "資源足夠", "needs-room": "需釋放資源",
  "too-large": "超出硬體容量", "disk-full": "磁碟空間不足", unavailable: "環境未就緒",
};
const ranks: Record<string, number> = { ready: 0, fits: 1, "needs-room": 2, "too-large": 3, "disk-full": 3, unavailable: 3 };
export function recipeRank(recipe: Recipe, status: Status | null): number {
  return ranks[status?.availability?.[recipe.id] || ""] ?? 4;
}
export function orderRecipes(recipes: Recipe[], status: Status | null): Recipe[] {
  return [...recipes].sort((a, b) => {
    const installed = (r: Recipe) => Number(status?.deployments.some(d => d.recipe_id === r.id && d.installed));
    const memory = (r: Recipe) => r.engine === "openvino" ? r.ram_mib : r.vram_mib;
    return recipeRank(a, status) - recipeRank(b, status) || Number(b.maturity === "verified") - Number(a.maturity === "verified") ||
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
  return [...models].sort((a, b) => rank(a) - rank(b));
}

export function hubCompatibility(model: HubModel, intel = false): { checkable: boolean; label: string } {
  if (model.gated) return { checkable: false, label: "需先取得模型授權" };
  if (intel && !model.id.startsWith("OpenVINO/")) return { checkable: false, label: "需要 OpenVINO 格式" };
  const tasks = intel ? ["", "text-generation", "conversational"] : ["", "text-generation", "conversational", "automatic-speech-recognition", "text-to-image", "image-to-image"];
  if (tasks.includes(model.pipeline_tag || "")) return { checkable: true, label: "尚未檢查" };
  return { checkable: false, label: "此任務尚無共用配方" };
}

export function hubCandidates(models: HubModel[], recipes: Recipe[], intel = false): HubModel[] {
  const known = new Set(recipes.map(recipe => recipe.hf_repo));
  return models.filter(model => known.has(model.id) || (model.check?.state !== "unsupported" && hubCompatibility(model, intel).checkable));
}
