"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Download, KeyRound, LoaderCircle, LogOut, Play, Square, Terminal, Trash2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CopyButton } from "@/components/copy-button";
import { inferenceCommand } from "@/lib/inference-command";
import { applicationBusy, applicationPage, applicationPhases, deviceLabel, type Application } from "@/lib/applications";
import { api, bytes, errorMessage, mib, phaseLabels, post, type Deployment, type Hardware, type Status } from "@/lib/api";

export type Look = "a" | "b" | "c";
type AppActions = {busy: boolean; onEdit?: (id: string) => void; onStart: (app: Application) => void; onStop: (id: string) => void; onUninstall: (id: string) => Promise<void>};
type Item = {kind: "model"; id: string; model: Deployment} | {kind: "application"; id: string; app: Application};
type Props = {
  look: Look;
  status: Status | null;
  connected: boolean | null;
  items: Item[];
  appActions: AppActions;
  endpoint: (alias: string) => string;
  onLogout: () => void;
  onError: (message: string) => void;
  onUse: (alias: string) => void;
  onPreview: (recipeId: string) => void;
  onModelAction: (work: () => Promise<unknown>) => void;
  empty: ReactNode;
};

/** The My page: the machine's resources, then every model and app this store holds. */
export function Mine(props: Props) {
  const machine = <Machine {...props} />;
  const list = props.items.length ? <Items {...props} /> : props.empty;
  return <section className="space-y-6" aria-label="我的模型與應用">{props.look === "c" ? <>{list}{machine}</> : <>{machine}{list}</>}</section>;
}

function useHardware() {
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
  return {hardware, error};
}

type Meter = {label: string; used?: number; total?: number};
function meters(status: Status | null, hardware: Hardware | null): Meter[] {
  const shared = status?.gpu.shared_memory;
  const free = (total?: number, available?: number) => total != null && available != null ? total - available : undefined;
  return [
    ...(!shared ? [{label: "GPU 記憶體", used: status ? status.gpu.memory_used_mib * 1024 ** 2 : undefined, total: status ? status.gpu.memory_total_mib * 1024 ** 2 : undefined}] : []),
    {label: shared ? "共享記憶體" : "記憶體", used: free(hardware?.runtime_ram.total_bytes, hardware?.runtime_ram.available_bytes), total: hardware?.runtime_ram.total_bytes},
    {label: "磁碟", used: free(hardware?.storage.total_bytes, hardware?.storage.virtual_free_bytes), total: hardware?.storage.total_bytes},
  ];
}
function measure({used, total}: Meter) {
  const known = total != null && total > 0 && used != null && Number.isFinite(used);
  const value = known ? Math.max(0, Math.min(total, used)) : 0;
  return {known, value, percentage: known ? Math.round((value / total!) * 100) : 0};
}
const Bar = ({percentage, className = ""}: {percentage: number; className?: string}) => <span className={`block h-1.5 overflow-hidden rounded-full bg-muted ${className}`} aria-hidden="true"><span className="block h-full rounded-full bg-foreground" style={{width: `${percentage}%`}} /></span>;
const meterLabel = (meter: Meter) => { const m = measure(meter); return m.known ? `${meter.label}：已用 ${bytes(m.value)}，總計 ${bytes(meter.total)}，${m.percentage}%` : `${meter.label}：未取得`; };
const meterValue = (meter: Meter) => { const m = measure(meter); return m.known ? `${bytes(m.value)} / ${bytes(meter.total)}` : "未取得"; };

function Machine({look, status, connected, onLogout}: Props) {
  const {hardware, error: hardwareError} = useHardware();
  const [error, setError] = useState("");
  const rows = meters(status, hardware);
  const state = error || hardwareError || (connected === null ? "連線中" : connected ? "已連線" : "連線中斷");
  const footer = <div className="flex items-center gap-2">
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground"><span className={`size-2 shrink-0 rounded-full ${connected ? "bg-foreground" : "border border-muted-foreground"}`} /><span className="truncate">{state}</span></span>
    <CopyButton variant="ghost" size="sm" label="複製 API key" icon={<KeyRound />} value={() => api<{ key: string }>("api-key").then(data => data.key)} onError={setError}>API key</CopyButton>
    <Button variant="ghost" size="sm" onClick={onLogout}><LogOut />登出</Button>
  </div>;
  if (look === "b") return <section aria-label="執行環境" className="space-y-3">
    <div className="grid grid-cols-3 gap-2 sm:gap-4">{rows.map(meter => <div key={meter.label} role="img" aria-label={meterLabel(meter)} className="rounded-xl border p-3 sm:p-4"><p className="truncate text-xs text-muted-foreground">{meter.label}</p><p className="mt-1 text-sm font-medium tabular-nums sm:text-base">{measure(meter).known ? `${measure(meter).percentage}%` : "未取得"}</p><Bar className="mt-2 w-full" percentage={measure(meter).percentage} /><p className="mt-2 hidden text-xs text-muted-foreground tabular-nums sm:block">{meterValue(meter)}</p></div>)}</div>
    {footer}
  </section>;
  return <Card aria-label="執行環境" role="region" className="gap-0 py-0">
    {look === "c" && <h2 className="px-4 pt-4 text-sm font-medium">這台電腦</h2>}
    <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-3 p-4 text-xs">{rows.map(meter => <div key={meter.label} role="img" aria-label={meterLabel(meter)} className="contents"><dt className="text-muted-foreground">{meter.label}</dt><dd><Bar className="w-full" percentage={measure(meter).percentage} /></dd><dd className="text-right tabular-nums">{meterValue(meter)}</dd></div>)}</dl>
    <div className="border-t px-4 py-2">{footer}</div>
  </Card>;
}

function Items(props: Props) {
  const {look, items} = props;
  if (look === "b") {
    const models = items.filter(item => item.kind === "model");
    const apps = items.filter(item => item.kind === "application");
    return <>{[["模型", models], ["應用", apps]].map(([title, rows]) => (rows as Item[]).length > 0 && <section key={title as string} className="space-y-3"><h2 className="text-sm font-medium">{title as string}</h2><div className="divide-y rounded-xl border">{(rows as Item[]).map(item => <div key={`${item.kind}:${item.id}`} className="p-4"><Row {...props} item={item} /></div>)}</div></section>)}</>;
  }
  return <div className="grid gap-4 md:grid-cols-2">{items.map(item => <Card key={`${item.kind}:${item.id}`} data-application={item.kind === "application" ? item.id : undefined} className="py-4"><div className="flex h-full flex-col px-4"><Row {...props} item={item} /></div></Card>)}</div>;
}

/** One model or app: name and state, its address when it has one, then its actions at the right. */
function Row({item, look, appActions, endpoint, onError, onUse, onPreview, onModelAction}: Props & {item: Item}) {
  const [removing, setRemoving] = useState(false);
  const kind = look === "b" ? "" : item.kind === "model" ? "模型" : "應用";
  let title: string, state: string, detail: string, busyState = false, address: ReactNode = null, actions: ReactNode, failure = "";
  if (item.kind === "model") {
    const d = item.model;
    title = d.title; state = phaseLabels[d.phase] ?? d.phase; busyState = ["installing", "starting", "stopping"].includes(d.phase);
    detail = [kind, mib(d.engine === "openvino" ? d.ram_mib : d.vram_mib), d.active_requests ? `${d.active_requests} 個請求` : ""].filter(Boolean).join("，");
    failure = d.error ?? "";
    if (d.ready) address = <div className="flex items-center gap-1"><code className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={endpoint(d.alias)}>{endpoint(d.alias)}</code><CopyButton variant="ghost" size="icon-sm" label={`複製 ${d.title} endpoint`} value={() => endpoint(d.alias)} onError={onError} /></div>;
    actions = d.ready || d.phase === "unhealthy" ? <>
      {d.ready && <CopyButton variant="ghost" size="sm" label={`複製 ${d.title} 測試指令`} icon={<Terminal />} value={() => api<{ key: string }>("api-key").then(({ key }) => inferenceCommand(d, endpoint(d.alias), key, /Windows/i.test(navigator.userAgent) ? "powershell" : "posix"))} onError={onError}>測試指令</CopyButton>}
      <Button size="sm" variant="outline" disabled={appActions.busy || d.active_requests > 0} onClick={() => onModelAction(() => post(`deployments/${d.alias}/stop`))}><Square />停止</Button>
      {d.ready && <Button size="sm" onClick={() => onUse(d.alias)}>使用</Button>}
    </> : <Button size="sm" disabled={appActions.busy || busyState} onClick={() => onPreview(d.recipe_id)}>{d.installed ? "啟動" : "重試安裝"}</Button>;
  } else {
    const app = item.app; const {busy, onEdit, onStart, onStop} = appActions;
    title = app.title; busyState = applicationBusy(app); state = app.error ? applicationPhases.error : applicationPhases[app.phase] ?? app.phase;
    failure = app.error ?? "";
    detail = [kind, app.made ? "你做的" : "", deviceLabel(app), mib(app.ram_mib)].filter(Boolean).join("，");
    actions = <>
      {(app.installed || app.phase === "error") && !busyState && app.phase !== "ready" && <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`移除 ${app.title}`} onClick={() => setRemoving(true)}><Trash2 /></Button>}
      {app.made && onEdit && !busyState && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit(app.id)}>修改</Button>}
      {app.phase === "ready" ? <><Button size="sm" variant="outline" aria-label={`停止 ${app.title}`} disabled={busy || app.active_requests > 0} onClick={() => onStop(app.id)}><Square />停止</Button><a href={applicationPage(app.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({size: "sm"})}>開啟<ArrowUpRight /></a></>
        : busyState ? <Button size="sm" variant="outline" disabled={busy || app.phase === "stopping"} onClick={() => onStop(app.id)}>取消</Button>
        : <Button size="sm" disabled={busy} onClick={() => onStart(app)}>{app.installed ? <><Play />啟動</> : <><Download />{app.phase === "error" ? "重試安裝" : "安裝"}</>}</Button>}
    </>;
  }
  const running = item.kind === "model" ? item.model.ready : item.app.phase === "ready";
  return <div className="flex h-full flex-col gap-3">
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1"><h3 className="text-sm font-medium break-words">{title}</h3>{item.kind === "application" && !item.app.made && <a href={`https://huggingface.co/spaces/${item.app.space}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">{item.app.space.split("/")[0]}<ArrowUpRight className="size-3" /></a>}</div>
      <span className="flex shrink-0 items-center gap-1.5 pt-0.5 text-xs" role="status">{busyState ? <LoaderCircle className="size-3 motion-safe:animate-spin" /> : <span className={`size-2 rounded-full ${running ? "bg-foreground" : "border border-muted-foreground"}`} />}{state}</span>
    </div>
    {failure && <p className="break-words text-xs text-muted-foreground">{failure}</p>}
    {address}
    <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2"><p className="min-w-0 text-xs text-muted-foreground">{detail}</p><div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div></div>
    {item.kind === "application" && <Dialog open={removing} onOpenChange={setRemoving}><DialogContent><DialogHeader><DialogTitle>移除 {title}</DialogTitle><DialogDescription>會刪除這個應用的模型快取與暫存輸出。之後可以重新安裝。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRemoving(false)}>取消</Button><Button disabled={appActions.busy} onClick={() => void appActions.onUninstall(item.id).then(() => setRemoving(false)).catch(() => {})}>移除</Button></DialogFooter></DialogContent></Dialog>}
  </div>;
}
