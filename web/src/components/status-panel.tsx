"use client";

import { useEffect, useState } from "react";
import { KeyRound, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/copy-button";
import { api, bytes, errorMessage, type Hardware, type Status } from "@/lib/api";

/** The machine at a glance, above the My page: memory and disk use, connection, the API key and sign-out. */
export function StatusStrip({ status, connected, onLogout }: { status: Status | null; connected: boolean | null; onLogout: () => void }) {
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
  const shared = status?.gpu.shared_memory;

  return <section aria-label="執行環境" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border px-4 py-3 text-xs">
    {!shared && <Usage label="GPU 記憶體" total={status ? status.gpu.memory_total_mib * 1024 ** 2 : undefined} used={status ? status.gpu.memory_used_mib * 1024 ** 2 : undefined} />}
    <Usage label={shared ? "共享記憶體" : "記憶體"} total={hardware?.runtime_ram.total_bytes} free={hardware?.runtime_ram.available_bytes} />
    <Usage label="磁碟" total={storage?.total_bytes} free={storage?.virtual_free_bytes} />
    <span className="flex items-center gap-2 text-muted-foreground"><span className={`size-2 rounded-full ${connected ? "bg-foreground" : "border border-muted-foreground"}`} />{error || (connected === null ? "連線中" : connected ? "已連線" : "連線中斷")}</span>
    <span className="ml-auto flex gap-2"><CopyButton variant="ghost" size="sm" label="複製 API key" icon={<KeyRound />} value={() => api<{ key: string }>("api-key").then(data => data.key)} onError={setError}>API key</CopyButton><Button variant="ghost" size="sm" onClick={onLogout}><LogOut />登出</Button></span>
  </section>;
}

function Usage({ label, total, free, used: measuredUsed }: { label: string; total?: number; free?: number; used?: number }) {
  const usage = measuredUsed ?? (total != null && free != null ? total - free : undefined);
  const known = total != null && total > 0 && Number.isFinite(total) && usage != null && Number.isFinite(usage);
  const used = known ? Math.max(0, Math.min(total, usage)) : undefined;
  const percentage = known ? Math.round((used! / total) * 100) : 0;
  return <span className="flex items-center gap-2" role="img" aria-label={known ? `${label}：已用 ${bytes(used)}，總計 ${bytes(total)}，${percentage}%` : `${label}：未取得`}>
    <span className="text-muted-foreground">{label}</span>
    <span className="tabular-nums">{known ? `${bytes(used)} / ${bytes(total)}` : "未取得"}</span>
    <span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden="true"><span className="block h-full rounded-full bg-foreground" style={{ width: `${percentage}%` }} /></span>
  </span>;
}
