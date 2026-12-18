export type Application = {id: string; title: string; description: string; space: string; revision: string; likes: number; license: string; ram_mib: number; disk_mib: number; runtime: string; phase: string; installed: boolean; error?: string; finished?: number; active_requests: number; device?: "gpu" | "cpu"; device_reason?: string};
export const applicationPhases: Record<string, string> = {preparing: "正在準備執行環境", dependencies: "正在安裝應用依賴", downloading: "正在下載模型檔案", loading: "正在載入模型與網頁服務", ready: "已準備完成", stopped: "已停止", stopping: "正在停止", error: "需要處理"};
export const applicationBusy = (app: Application) => ["preparing", "dependencies", "downloading", "loading", "stopping"].includes(app.phase);
export const applicationPage = (id: string) => `/application.html?id=${encodeURIComponent(id)}`;
export function orderApplications(apps: Application[], query: string) {
  return apps.filter(app => `${app.title} ${app.space} ${app.description}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => Number(b.phase === "ready") - Number(a.phase === "ready") || b.likes - a.likes);
}
export const managedApplication = (app: Application) => app.installed || applicationBusy(app) || app.phase === "error";
export function installedItems<T extends {alias: string; phase: string}>(models: T[], apps: Application[]) {
  const rows = [...models.map(model => ({kind: "model" as const, id: model.alias, phase: model.phase, model})), ...apps.filter(managedApplication).map(app => ({kind: "application" as const, id: app.id, phase: app.phase, app}))];
  return rows.sort((a, b) => Number(b.phase === "ready") - Number(a.phase === "ready"));
}
/** A launch URL must point at this app's own host, or at loopback when the store itself runs on loopback. */
export function launchAllowed(url: string, id: string, location: {hostname: string}) {
  const target = new URL(url);
  return target.hostname === `app-${id}.${location.hostname}` && target.protocol === "https:" || target.hostname === "127.0.0.1" && ["127.0.0.1", "localhost"].includes(location.hostname) && target.protocol === "http:";
}
/** Where a running app computes, as the app itself reports it. Unknown until it runs. */
export function deviceLabel(app: Pick<Application, "phase" | "device" | "device_reason">) {
  if (app.phase !== "ready" || !app.device) return "";
  return app.device === "gpu" ? "GPU" : "CPU";
}
