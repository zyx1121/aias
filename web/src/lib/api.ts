export type Recipe = { id: string; title: string; engine: string; model: string; hf_repo: string; downloads?: number; revision?: string; capabilities: string[]; vram_mib: number; ram_mib: number; disk_mib: number; context: number; license: string; description: string; maturity: string };
export type Deployment = { alias: string; recipe_id: string; title: string; model: string; engine: string; capabilities: string[]; phase: string; ready: boolean; installed: boolean; active_requests: number; error?: string; ram_mib: number; vram_mib: number };
export type Job = { job_id: string; kind: string; alias: string; state: string; detail: string; started: string; finished?: string; result?: Record<string, unknown> };
export type Status = { catalog_size?: number; deployments: Deployment[]; jobs: Job[]; gpu: { shared_memory?: boolean; backend?: string; name: string; memory_total_mib: number; memory_used_mib: number; memory_free_mib: number }; budget_mib: number; reserved_mib: number; availability?: Record<string, string>; gpu_error?: string; domain: string; version: string };
export type Plan = { fits: boolean; can_fit: boolean; need_mib: number; budget_mib: number; reserved_mib: number; free_mib: number; ram_mib: number; disk_mib: number; evict: string[]; reason?: string; yield_apps?: boolean; yield_mib?: number };
export type HubModel = { compatibility_code?: string; check?: {state: string; reason?: string; checked_at: string} | null; id: string; pipeline_tag?: string; downloads: number; likes: number; gated: boolean | string; recipe_ids: string[]; source_url: string };
export type Hardware = { cpu: { name: string; threads: number; cores?: number }; ram: { total_bytes: number; available_bytes: number }; runtime_ram: { total_bytes: number; available_bytes: number }; storage: { free_bytes: number; total_bytes: number; virtual_free_bytes: number; host_verified: boolean; host_total_bytes: number; host_free_bytes: number; host_device: string }; npu: { name: string }[]; host: { os?: string; age_seconds?: number }; backends: { id: string; available: boolean; reason?: string }[] };

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/${path}`, { ...options, credentials: "same-origin", headers: { ...(options?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...options?.headers } });
  // A gateway that is restarting answers with an empty or HTML body: treat it like a dropped connection.
  const text = await response.text();
  if (response.ok && !text) return undefined as T;
  let data;
  try { data = JSON.parse(text); } catch { throw new Unreachable(); }
  if (!response.ok) throw new Error(data.error?.message || data.error || "操作失敗，請稍後再試。");
  return data;
}

export function post<T>(path: string, body: unknown = {}) { return api<T>(path, { method: "POST", body: JSON.stringify(body) }); }
export const mib = (n: number) => `${(n / 1024).toFixed(1)} GiB`;
export const bytes = (n?: number) => n == null ? "未取得" : `${(n / 1024 ** 3).toFixed(1)} GiB`;
export const capabilityLabels: Record<string, string> = { "text-generation": "聊天", "image-text-to-text": "多模態聊天", "text-to-audio": "音訊生成", "text-to-speech": "語音合成", "automatic-speech-recognition": "語音辨識", "audio-to-audio": "音訊轉換", "audio-classification": "音訊分類", chat: "聊天", vision: "看圖", "text-to-image": "文字生圖", "image-to-image": "圖生圖", transcription: "語音轉文字", diarization: "說話者分離", music: "音樂", "sound-effects": "音效" };
export const phaseLabels: Record<string, string> = { ready: "已啟動", stopped: "已安裝", installing: "安裝中", starting: "啟動中", stopping: "停止中", error: "需要處理", unhealthy: "執行環境異常" };
export const offlineMessage = "連不上商店，正在重試。";
/** The store did not answer: no connection, or a body that is not the API's JSON. */
export class Unreachable extends Error {}
/** Network failures (fetch throws TypeError) read as one plain sentence, never the browser's English text. */
export function errorMessage(error: unknown) { return error instanceof TypeError || error instanceof Unreachable ? "連不上商店，請再試一次。" : error instanceof Error ? error.message : "操作失敗，請稍後再試。"; }

export function fileDataURL(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) return Promise.reject(new Error("圖片上限為 5 MB。"));
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("無法讀取圖片。")); reader.readAsDataURL(file); });
}
