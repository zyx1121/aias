"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, Pause, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, errorMessage, post, type Status } from "@/lib/api";

type Scan = { state: string; limit: number; processed: number; checked: number; compatible: number; unsupported: number; retry: number; detail?: string; updated_at: string };

export function CatalogScan({ active, status }: { active: boolean; status: Status | null }) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [live, setLive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        // A static summary keeps catalog-only upgrades visible on older nodes.
        const response = await fetch(live ? "/api/v1/hub/scan" : "/catalog-scan-summary.json", { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (live && response.status === 404) { setLive(false); return; }
        if (!response.ok) return;
        const data: Scan = await response.json();
        if (!controller.signal.aborted && typeof data.checked === "number") setScan(data);
      } catch { /* Existing nodes may not have a batch summary yet. */ }
      finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [active, live]);

  async function change() {
    setBusy(true); setError("");
    try {
      setScan(scan?.state === "running" ? await api<Scan>("hub/scan", { method: "DELETE" }) : await post<Scan>("hub/scan", { limit: 1500 }));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  if (!scan) return null;
  const runnable = Object.values(status?.availability || {}).filter(value => ["ready", "fits", "needs-room"].includes(value)).length;
  return <section className="space-y-2 rounded-xl border p-4" aria-label="批次配方檢查">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">已檢查 {scan.checked} 個 · 配方通過 {scan.compatible} 個{runnable > 0 && <span className="text-muted-foreground"> · 容量可容納 {runnable} 個</span>}</p>
      {live && <Button size="sm" variant="outline" disabled={busy} onClick={() => void change()}>{scan.state === "running" ? <><Pause />暫停檢查</> : <><RefreshCw />{scan.state === "paused" || scan.state === "error" ? "繼續檢查" : "再檢查 1,500 個"}</>}</Button>}
    </div>
    <p className="text-xs text-muted-foreground">配方通過代表格式與必要檔案符合要求；完成實際推論測試的模型另標示「實機已驗證」。</p>
    {scan.state === "running" && <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle className="size-3 motion-safe:animate-spin" />本輪 {scan.processed} / {scan.limit}，關閉網頁後仍會繼續。</p>}
    {scan.state !== "running" && <p className="text-xs text-muted-foreground">{scan.state === "paused" ? "已暫停" : scan.state === "error" ? "檢查中斷，可繼續" : "本輪檢查完成"} · {scan.unsupported} 個未通過{scan.retry > 0 ? ` · ${scan.retry} 個待重試` : ""}</p>}
    {(error || scan.detail) && <p role="status" className="break-words text-xs text-muted-foreground">{error || scan.detail}</p>}
  </section>;
}
