"use client";

import { useEffect, useState } from "react";
import { KeyRound, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { api, bytes, errorMessage, mib, type Hardware, type Status } from "@/lib/api";

export function StatusPanel({ status, connected, onKey, onLogout }: { status: Status | null; connected: boolean | null; onKey: () => void; onLogout: () => void }) {
  const [hardware, setHardware] = useState<Hardware | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api<Hardware>("hardware", { signal: controller.signal });
        if (!controller.signal.aborted) { setHardware(result); setError(""); }
      } catch (e) { if (!controller.signal.aborted) setError(errorMessage(e)); }
      finally { inFlight = false; }
    };
    const initial = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);
  const storage = hardware?.storage;

  return <section className="space-y-8" aria-label="硬體與連線狀態">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
      <div className="min-w-0 space-y-2"><div className="flex flex-wrap items-center gap-3"><h2 className="text-sm font-medium">{status?.domain?.split('.')[0] || "AIAS"}</h2><span className="flex items-center gap-2 text-xs text-muted-foreground"><span className={`size-2 rounded-full ${connected ? "bg-foreground" : "border border-muted-foreground"}`} />{connected === null ? "連線中" : connected ? "已連線" : "連線中斷"}</span></div><p className="text-sm text-muted-foreground">{status?.gpu.name || (status ? "未偵測到 GPU" : "正在取得硬體")}</p><p className="text-xs text-muted-foreground">{status?.deployments.filter(d => d.ready).length ?? 0} 個模型執行中</p></div>
      <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={onKey}><KeyRound />連線金鑰</Button><Button variant="ghost" size="sm" onClick={onLogout}><LogOut />登出</Button></div>
    </div>
    {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <UsageRing label="GPU 記憶體" total={status ? status.gpu.memory_total_mib * 1024 ** 2 : undefined} used={status ? status.gpu.memory_used_mib * 1024 ** 2 : undefined} />
      <UsageRing label="系統記憶體" total={hardware?.ram.total_bytes} free={hardware?.ram.available_bytes} />
      <UsageRing label={`磁碟${storage?.host_device ? ` ${storage.host_device}` : ""}`} total={storage?.host_total_bytes} free={storage?.host_verified ? storage.host_free_bytes : undefined} />
    </div>
    <dl className="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2">
      <Detail label="CPU" value={hardware?.cpu.name}><span>{hardware?.cpu.cores ? `${hardware.cpu.cores} 核心 · ` : ""}{hardware?.cpu.threads} 執行緒</span></Detail>
      <Detail label="GPU" value={status?.gpu.name} />
      <Detail label="NPU" value={hardware ? hardware.npu.map(n => n.name).join("、") || "未偵測到" : undefined} />
      <Detail label="系統" value={hardware?.host.os} />
      <Detail label="連線位址" value={status?.domain || (typeof location !== "undefined" ? location.host : undefined)} />
      <Detail label="版本" value={status?.version} />
    </dl>
    <section className="space-y-4" aria-label="執行環境資源">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-sm font-medium">執行環境</h2><p className="text-xs text-muted-foreground">{status ? `模型已配置 ${mib(status.reserved_mib)} / ${mib(Math.max(0, status.budget_mib))} VRAM 預算` : "正在取得資源"}</p></div>
      <div className="grid gap-4 sm:grid-cols-2"><UsageRing label="WSL 記憶體" total={hardware?.runtime_ram.total_bytes} free={hardware?.runtime_ram.available_bytes} /><UsageRing label="WSL 磁碟" total={storage?.total_bytes} free={storage?.virtual_free_bytes} /></div>
    </section>
    {hardware?.host.age_seconds != null && <p className="text-xs text-muted-foreground">系統硬體資料更新於 {Math.max(0, Math.round(hardware.host.age_seconds))} 秒前</p>}
  </section>;
}

function Detail({ label, value, children }: { label: string; value?: string; children?: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words">{value || "未取得"}</dd>{value && children && <dd className="mt-1 text-xs text-muted-foreground">{children}</dd>}</div>;
}

function UsageRing({ label, total, free, used: measuredUsed }: { label: string; total?: number; free?: number; used?: number }) {
  const usage = measuredUsed ?? (total != null && free != null ? total - free : undefined);
  const known = total != null && total > 0 && Number.isFinite(total) && usage != null && Number.isFinite(usage);
  const used = known ? Math.max(0, Math.min(total, usage)) : undefined;
  const percentage = known ? (used! / total) * 100 : 0;
  const description = known ? `${label}：已用 ${bytes(used)}，總計 ${bytes(total)}，${Math.round(percentage)}%` : `${label}：未取得`;
  return <Card><CardContent className="flex flex-col items-center gap-4 py-6">
    <h3 className="text-sm font-medium">{label}</h3>
    <div className="relative size-32" role="img" aria-label={description}>
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden="true"><circle cx="60" cy="60" r="50" fill="none" stroke="currentColor" strokeWidth="9" className="text-muted" /><circle cx="60" cy="60" r="50" fill="none" stroke="currentColor" strokeWidth="9" pathLength="100" strokeDasharray={`${percentage} ${100 - percentage}`} className="text-foreground motion-safe:transition-[stroke-dasharray]" /></svg>
      <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center font-mono text-2xl">{known ? `${Math.round(percentage)}%` : "未取得"}</span>
    </div>
    <div className="space-y-1 text-center text-xs tabular-nums"><p>已用 {bytes(used)}</p><p className="text-muted-foreground">總計 {bytes(known ? total : undefined)}</p></div>
  </CardContent></Card>;
}
