import type { Deployment, Job, Recipe } from "./api";

export const workspaceModes = [
  { id: "chat", label: "聊天", capabilities: ["chat"] },
  { id: "image", label: "圖片", capabilities: ["text-to-image"] },
  { id: "audio", label: "音訊", capabilities: ["music", "sound-effects", "transcription", "diarization"] },
] as const;
export type WorkspaceMode = typeof workspaceModes[number]["id"];
export type WorkspaceModel = Pick<Deployment, "alias" | "title" | "capabilities" | "ready" | "phase">;

export function workspaceMode(model?: { capabilities: string[] }): WorkspaceMode {
  return workspaceModes.find(mode => model?.capabilities.some(cap => (mode.capabilities as readonly string[]).includes(cap)))?.id ?? "chat";
}

export function workspaceModels(deployments: Deployment[], recipes: Recipe[], preferred: string, mode: WorkspaceMode): WorkspaceModel[] {
  const capabilities: readonly string[] = workspaceModes.find(item => item.id === mode)!.capabilities;
  const supports = (model: { capabilities: string[] }) => model.capabilities.some(cap => capabilities.includes(cap));
  const models: WorkspaceModel[] = deployments.filter(model => model.ready && supports(model));
  const recipe = recipes.find(item => item.id === preferred);
  const target = deployments.find(model => model.alias === preferred) ?? (recipe ? {
    alias: recipe.id, title: recipe.title, capabilities: recipe.capabilities, ready: false, phase: "queued",
  } : undefined);
  if (target && !target.ready && supports(target)) models.unshift(target);
  return models;
}

export function orderDeployments(deployments: Deployment[]): Deployment[] {
  return [...deployments].sort((a, b) => Number(b.ready) - Number(a.ready));
}

export function launchProgress(job: Job, deployment?: Pick<Deployment, "phase" | "ready">): string {
  if (job.state === "error") return job.kind === "install" ? "安裝未完成" : "啟動未完成";
  if (job.state === "done") return deployment?.ready ? "已準備完成" : "安裝完成";
  const detail = job.detail.toLowerCase();
  if (detail.startsWith("stopping ")) return "正在釋放模型記憶體";
  if (detail.includes("warming up")) return "正在載入模型並暖機";
  if (detail.includes("loading weights") || detail.includes("loading the model")) return "正在將模型載入 GPU";
  if (detail.includes("checking the inference worker image")) return "正在準備推論環境";
  // Install-and-start remains one install job while the deployment starts.
  if (deployment?.phase === "starting") return "正在啟動推論服務";
  if (detail.includes("verifying sha256")) return "正在驗證模型檔案";
  if (/fetching \d+ files/.test(detail) || detail.includes("downloading model") || detail.startsWith("pulling manifest") || /^pulling [a-f0-9]+/.test(detail)) return "正在下載模型檔案";
  if (detail.includes("preparing the ") || /pulling|building|extracting|pull complete|build complete/.test(detail)) return "正在準備執行環境";
  return job.kind === "start" ? "正在準備啟動模型" : "正在準備安裝";
}

export function jobNotifications(jobs: Job[], deployments: Deployment[], dismissed: ReadonlySet<string>, now: number): Job[] {
  const latest = new Map<string, Job>();
  const sorted = [...jobs].sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
  for (const job of sorted) {
    if (["install", "start", "stop"].includes(job.kind) && !latest.has(job.alias)) latest.set(job.alias, job);
  }
  return sorted.filter(job => {
    if (job.state === "running") return true;
    if (dismissed.has(job.job_id) || !["install", "start"].includes(job.kind) || latest.get(job.alias) !== job) return false;
    const age = now - Date.parse(job.finished ?? "");
    if (!Number.isFinite(age) || age < 0 || age > 10 * 60 * 1000) return false;
    return job.state === "error" || (job.state === "done" && deployments.some(model => model.alias === job.alias && model.ready));
  });
}
