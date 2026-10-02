"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, Check, Copy, Cpu, Download, HardDrive, KeyRound, LoaderCircle, LogOut, Play, Search, Square, X } from "lucide-react";
import { TaskShell } from "@/components/task-shell";
import { TaskThemeToggle } from "@/components/task-theme";
import { cornerLink } from "@/components/corners";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Workspace } from "@/components/workspace";
import { api, post, bytes, mib, capabilityLabels, phaseLabels, errorMessage, type Recipe, type Status, type Plan, type Hardware, type HubModel } from "@/lib/api";

type View = "store" | "models" | "workspace";

export function StoreApp() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [key, setKey] = useState("");
  const [view, setView] = useState<View>("store");
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [hub, setHub] = useState<HubModel[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [planRecipe, setPlanRecipe] = useState<Recipe | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [hardware, setHardware] = useState<Hardware | null>(null);
  const [hardwareOpen, setHardwareOpen] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [inferenceKey, setInferenceKey] = useState("");
  const [keyRole, setKeyRole] = useState<"inference" | "admin">("inference");
  const [copied, setCopied] = useState(false);
  const [preferredModel, setPreferredModel] = useState("");

  const refresh = useCallback(async () => { try { setStatus(await api<Status>("status")); } catch (e) { setError(errorMessage(e)); } }, []);

  useEffect(() => {
    let live = true;
    const bootstrap = async () => {
      try {
        const params = new URLSearchParams(window.location.hash.slice(1));
        const setup = params.get("setup");
        if (setup) { window.history.replaceState(null, "", window.location.pathname); await post("session", { key: setup }); }
        const session = await api<{ authenticated: boolean }>("session");
        if (live) setAuthenticated(session.authenticated);
      } catch (e) { if (live) { setAuthenticated(false); setError(errorMessage(e)); } }
    };
    void bootstrap();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    let live = true;
    void api<{ recipes: Recipe[] }>("recipes").then(data => { if (live) setRecipes(data.recipes); }).catch(e => setError(errorMessage(e)));
    const timer = window.setInterval(() => void refresh(), 3000);
    const initial = window.setTimeout(() => void refresh(), 0);
    return () => { live = false; window.clearInterval(timer); window.clearTimeout(initial); };
  }, [authenticated, refresh]);

  async function action(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); await refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  async function preview(recipe: Recipe) {
    setPlanRecipe(recipe); setPlan(null); setError("");
    try { setPlan(await post<Plan>("plan", { recipe_id: recipe.id })); } catch (e) { setError(errorMessage(e)); }
  }

  async function install(start: boolean, evict: boolean) {
    if (!planRecipe) return;
    const installed = status?.deployments.find(d => d.recipe_id === planRecipe.id)?.installed;
    await action(() => installed && start ? post(`deployments/${planRecipe.id}/start`, { evict }) : post("install", { recipe_id: planRecipe.id, start, evict }));
    setPlanRecipe(null); setView("models");
  }

  const openWorkspace = (id: string) => { setPreferredModel(id); setView("workspace"); };
  const running = status?.deployments.filter(d => d.ready) ?? [];
  const activeJobs = status?.jobs.filter(j => j.state === "running") ?? [];
  const modelEndpoint = (alias: string) => status?.domain ? `https://${alias}.${status.domain}/v1` : `${typeof window !== "undefined" ? window.location.origin : ""}/v1`;

  return <TaskShell title="AIAS" description={authenticated ? "挑選模型，在這台電腦上開始使用。" : "你的模型，你的電腦。"} lang="zh-TW" wide actions={<>
    {authenticated && ([['store', '商店'], ['models', '模型'], ['workspace', '工作台']] as const).map(([id, label]) => <button key={id} className={cornerLink} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{label}</button>)}
    <TaskThemeToggle lang="zh-TW" />
  </>}>
    {error && <div role="alert" className="mb-6 flex items-start justify-between gap-4 rounded-xl border p-4 text-sm"><p className="min-w-0 break-words">{error}</p><Button variant="ghost" size="icon-sm" aria-label="關閉訊息" onClick={() => setError("")}><X /></Button></div>}
    {authenticated === null ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />連線中</p> : !authenticated ? <form className="mx-auto mt-16 max-w-sm space-y-5" onSubmit={e => { e.preventDefault(); void action(async () => { await post("session", { key }); setKey(""); setAuthenticated(true); }); }}>
      <KeyRound className="size-6" /><h2 className="text-2xl font-medium">連線到你的 AIAS</h2><p className="text-sm text-muted-foreground">輸入這台電腦的管理金鑰。在安裝這台服務的電腦上開啟 AIAS，點選金鑰圖示取得管理金鑰。</p><label className="block space-y-2"><span className="text-sm">管理金鑰</span><Input autoComplete="off" type="password" value={key} onChange={e => setKey(e.target.value)} required /></label><Button type="submit" disabled={busy || !key} className="w-full">{busy ? "連線中" : "登入"}</Button>
    </form> : <>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b pb-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-sm"><span className="flex items-center gap-2"><span className="size-2 rounded-full bg-foreground" />{status?.domain?.split('.')[0] || "本機"}</span><span className="text-muted-foreground">{status?.gpu.name || (status ? "未偵測到 NVIDIA GPU" : "正在取得硬體")}</span><span className="font-mono text-xs text-muted-foreground">{running.length} 個模型執行中</span></div>
        <div className="flex items-center gap-1"><Button variant="ghost" size="sm" onClick={() => { setHardwareOpen(true); void api<Hardware>("hardware").then(setHardware).catch(e => setError(errorMessage(e))); }}><Cpu />硬體</Button><Button variant="ghost" size="icon-sm" aria-label="API 金鑰" onClick={() => { setKeyOpen(true); setInferenceKey(""); setKeyRole("inference"); setCopied(false); }}><KeyRound /></Button><Button variant="ghost" size="icon-sm" aria-label="登出" onClick={() => void action(async () => { await api("session", { method: "DELETE" }); setAuthenticated(false); })}><LogOut /></Button></div>
      </div>
      {activeJobs.length > 0 && <div className="mb-8 space-y-3 rounded-xl border p-4" aria-live="polite">{activeJobs.map(job => <div key={job.job_id} className="flex items-center gap-3"><LoaderCircle className="size-4 shrink-0 animate-spin" /><div className="min-w-0 flex-1"><p className="text-sm">{recipes.find(r => r.id === job.alias)?.title || job.alias}</p><p className="text-xs text-muted-foreground">{job.kind === "install" ? "下載與安裝中" : job.kind === "start" ? "載入模型中" : job.kind === "stop" ? "停止模型中" : "正在處理你的請求"}</p></div><Button variant="ghost" size="sm" onClick={() => void action(() => api(`jobs/${job.job_id}`, { method: "DELETE" }))}>取消</Button></div>)}</div>}
      {view === "store" && <section className="space-y-7">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); setSearching(true); setError(""); void api<{ models: HubModel[] }>(`hub?q=${encodeURIComponent(query)}`).then(data => setHub(data.models)).catch(e => setError(errorMessage(e))).finally(() => setSearching(false)); }}><Input aria-label="搜尋 Hugging Face 模型" placeholder="搜尋 Hugging Face 模型" value={query} onChange={e => setQuery(e.target.value)} /><Button type="submit" variant="outline" disabled={searching} aria-label="搜尋">{searching ? <LoaderCircle className="animate-spin" /> : <Search />}</Button>{hub && <Button variant="ghost" aria-label="返回推薦模型" onClick={() => { setHub(null); setQuery(""); }}><X /></Button>}</form>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"><h2 className="text-2xl font-medium">{hub ? "Hugging Face" : "為你的電腦挑選"}</h2><span className="text-xs text-muted-foreground">{hub ? `${hub.length} 個結果` : "可直接安裝的模型配方"}</span></div>
        {hub ? <div className="grid gap-4 md:grid-cols-2">{hub.length === 0 && <p className="text-sm text-muted-foreground">找不到符合的模型。</p>}{hub.map(model => <Card key={model.id}><CardContent className="space-y-4 pt-5"><a href={model.source_url} target="_blank" rel="noreferrer" className="flex min-w-0 items-start justify-between gap-3 text-sm font-medium"><span className="break-all">{model.id}</span><ArrowUpRight className="size-4 shrink-0" /></a><div className="flex flex-wrap gap-2">{model.pipeline_tag && <Badge variant="secondary">{model.pipeline_tag}</Badge>}{model.gated && <Badge variant="outline">需接受授權</Badge>}</div><div className="flex items-center justify-between gap-4"><span className="text-xs text-muted-foreground">{new Intl.NumberFormat("zh-TW", { notation: "compact" }).format(model.downloads || 0)} 次下載</span>{model.recipe_ids.length > 0 ? <Button size="sm" onClick={() => { const recipe = recipes.find(r => r.id === model.recipe_ids[0]); if (recipe) void preview(recipe); }}>查看安裝計畫</Button> : <span className="text-xs text-muted-foreground">尚無支援的安裝配方</span>}</div></CardContent></Card>)}</div> : <div className="grid gap-4 md:grid-cols-2">{recipes.map(recipe => {
          const deployment = status?.deployments.find(d => d.recipe_id === recipe.id);
          return <Card key={recipe.id}><CardContent className="flex h-full flex-col gap-4 pt-5"><div className="flex items-start justify-between gap-4"><div><h3 className="text-sm font-medium">{recipe.title}</h3><a className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" href={`https://huggingface.co/${recipe.hf_repo}`} target="_blank" rel="noreferrer">{recipe.hf_repo.split('/')[0]}<ArrowUpRight className="size-3" /></a></div><Badge variant="outline">{deployment ? phaseLabels[deployment.phase] : recipe.maturity === "verified" ? "已驗證" : "實驗性"}</Badge></div><div className="flex flex-wrap gap-2">{recipe.capabilities.map(cap => <Badge variant="secondary" key={cap}>{capabilityLabels[cap] || cap}</Badge>)}</div><div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t pt-4"><span className="text-xs text-muted-foreground">預估 VRAM {mib(recipe.vram_mib)}</span><Button size="sm" variant={deployment?.ready ? "outline" : "default"} disabled={busy || (!!deployment && ["installing", "starting", "stopping"].includes(deployment.phase))} onClick={() => deployment?.ready ? openWorkspace(recipe.id) : void preview(recipe)}>{deployment?.ready ? <><Play />使用</> : deployment?.installed ? <><Play />啟動</> : <><Download />安裝</>}</Button></div></CardContent></Card>;
        })}</div>}
      </section>}
      {view === "models" && <section className="space-y-5"><h2 className="text-2xl font-medium">已安裝模型</h2>{!status?.deployments.length && <Empty onStore={() => setView("store")} />}<div className="space-y-4">{status?.deployments.map(d => <Card key={d.alias}><CardContent className="space-y-4 pt-5"><div className="flex flex-wrap items-center justify-between gap-4"><div><h3 className="text-sm font-medium">{d.title}</h3><p className="mt-1 text-xs text-muted-foreground">{phaseLabels[d.phase]} · {mib(d.vram_mib)}{d.active_requests ? ` · ${d.active_requests} 個請求` : ""}</p></div><div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => void action(() => post(`deployments/${d.alias}/pin`, { pinned: !d.pinned }))}>{d.pinned ? "已保留" : "保留常駐"}</Button>{d.ready || d.phase === "unhealthy" ? <><Button size="sm" variant="outline" disabled={busy || d.active_requests > 0} onClick={() => void action(() => post(`deployments/${d.alias}/stop`))}><Square />停止</Button>{d.ready && <Button size="sm" onClick={() => openWorkspace(d.alias)}>使用</Button>}</> : <Button size="sm" disabled={busy || ["installing", "starting", "stopping"].includes(d.phase)} onClick={() => { const recipe = recipes.find(r => r.id === d.recipe_id); if (recipe) void preview(recipe); }}>{d.installed ? "啟動" : "重試安裝"}</Button>}</div></div>{d.error && <p className="break-words text-xs text-muted-foreground">{d.error}</p>}<div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-xs">{modelEndpoint(d.alias)}</code><Button variant="ghost" size="icon-sm" aria-label={`複製 ${d.title} endpoint`} onClick={() => void navigator.clipboard.writeText(modelEndpoint(d.alias)).catch(e => setError(errorMessage(e)))}><Copy /></Button></div></CardContent></Card>)}</div></section>}
      {view === "workspace" && <Workspace status={status} preferredModel={preferredModel} onStore={() => setView("store")} onRefresh={refresh} />}
      <div className="mt-12 flex flex-wrap justify-between gap-3 border-t pt-4 text-xs text-muted-foreground"><span>模型在這台電腦執行</span><span className="font-mono">{status ? `${mib(status.reserved_mib)} / ${mib(Math.max(0, status.budget_mib))} VRAM 預算` : "正在連線"}</span></div>
    </>}

    <Dialog open={!!planRecipe} onOpenChange={open => { if (!open) setPlanRecipe(null); }}><DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>{planRecipe?.title}</DialogTitle><DialogDescription>確認這次安裝與啟動所需的資源。</DialogDescription></DialogHeader>{!plan ? <p className="flex items-center gap-2 py-6 text-sm"><LoaderCircle className="size-4 animate-spin" />正在計算資源</p> : <div className="space-y-5"><dl className="grid grid-cols-2 gap-4 text-sm"><div><dt className="text-xs text-muted-foreground">模型 VRAM</dt><dd className="mt-1 font-mono">{mib(plan.need_mib)}</dd></div><div><dt className="text-xs text-muted-foreground">目前可用預算</dt><dd className="mt-1 font-mono">{mib(Math.max(0, plan.free_mib))}</dd></div><div><dt className="text-xs text-muted-foreground">預估磁碟需求</dt><dd className="mt-1 font-mono">{mib(plan.disk_mib)}</dd></div><div><dt className="text-xs text-muted-foreground">授權</dt><dd className="mt-1 break-words">{planRecipe?.license}</dd></div></dl>{plan.fits ? <p className="flex items-center gap-2 text-sm"><Check className="size-4" />目前資源足夠。</p> : plan.can_fit ? <div className="rounded-lg border p-3 text-sm"><p>需要先停止以下模型：</p><p className="mt-2 font-mono text-xs">{plan.evict.join("、")}</p></div> : <p className="text-sm text-muted-foreground">{plan.reason}</p>}<a href={`https://huggingface.co/${planRecipe?.hf_repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline">閱讀模型卡與授權<ArrowUpRight className="size-3" /></a></div>}<DialogFooter>{planRecipe && !status?.deployments.find(d => d.recipe_id === planRecipe.id)?.installed && <Button variant="outline" disabled={!plan || busy} onClick={() => void install(false, false)}>僅安裝</Button>}<Button disabled={!plan?.can_fit || busy} onClick={() => void install(true, !plan?.fits)}>{busy ? "處理中" : !plan?.fits && plan?.can_fit ? "停止上述模型並啟動" : "安裝並啟動"}</Button></DialogFooter></DialogContent></Dialog>

    <Dialog open={hardwareOpen} onOpenChange={setHardwareOpen}><DialogContent className="max-h-[80svh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle>這台電腦</DialogTitle><DialogDescription>{hardware?.host.os || "硬體與可用資源"}</DialogDescription></DialogHeader>{hardware ? <div className="space-y-5 text-sm"><div><p className="text-xs text-muted-foreground">CPU</p><p className="mt-1">{hardware.cpu.name}</p><p className="text-xs text-muted-foreground">{hardware.cpu.threads} 執行緒</p></div><div><p className="text-xs text-muted-foreground">GPU</p><p className="mt-1">{status?.gpu.name || "未偵測到 NVIDIA GPU"}</p><p className="text-xs text-muted-foreground">{status && mib(status.gpu.memory_total_mib)} VRAM</p></div><dl className="grid grid-cols-2 gap-5"><div><dt className="text-xs text-muted-foreground">系統記憶體</dt><dd className="mt-1 font-mono">{bytes(hardware.ram.total_bytes)}</dd></div><div><dt className="text-xs text-muted-foreground">WSL 可用記憶體</dt><dd className="mt-1 font-mono">{bytes(hardware.runtime_ram.available_bytes)}</dd></div><div><dt className="text-xs text-muted-foreground">磁碟可用空間</dt><dd className="mt-1 font-mono">{bytes(hardware.storage.free_bytes)}</dd></div><div><dt className="text-xs text-muted-foreground">NPU</dt><dd className="mt-1">{hardware.npu.length ? hardware.npu.map(n => n.name).join("、") : "未偵測到"}</dd></div></dl>{!hardware.storage.host_verified && <p className="flex items-center gap-2 text-xs text-muted-foreground"><HardDrive className="size-4" />尚未取得 Windows 實體磁碟資訊。</p>}<p className="border-t pt-4 text-xs text-muted-foreground">目前版本支援 NVIDIA。Intel／NPU backend 將在對應硬體驗證後提供。</p></div> : <p className="text-sm text-muted-foreground">讀取中</p>}</DialogContent></Dialog>
    <Dialog open={keyOpen} onOpenChange={setKeyOpen}><DialogContent><DialogHeader><DialogTitle>連線金鑰</DialogTitle><DialogDescription>{keyRole === "inference" ? "推論金鑰提供模型 API 存取權，可交給你的應用程式。" : "管理金鑰可登入商店、安裝及停止模型，請只保留給自己。"}</DialogDescription></DialogHeader><div className="flex gap-2">{([ ["inference", "推論 API"], ["admin", "管理登入"] ] as const).map(([role, label]) => <Button key={role} variant={keyRole === role ? "secondary" : "ghost"} onClick={() => { setKeyRole(role); setInferenceKey(""); setCopied(false); }}>{label}</Button>)}</div>{inferenceKey ? <div className="space-y-3"><Input readOnly value={inferenceKey} aria-label={keyRole === "admin" ? "管理金鑰" : "推論 API 金鑰"} type="password" className="font-mono" /><Button className="w-full" onClick={() => void navigator.clipboard.writeText(inferenceKey).then(() => setCopied(true)).catch(e => setError(errorMessage(e)))}>{copied ? <Check /> : <Copy />}{copied ? "已複製" : "複製金鑰"}</Button></div> : <Button onClick={() => void api<{ key: string }>(keyRole === "admin" ? "admin-key" : "api-key").then(data => { setInferenceKey(data.key); setCopied(false); }).catch(e => setError(errorMessage(e)))}>顯示金鑰</Button>}</DialogContent></Dialog>
  </TaskShell>;
}

export function Empty({ onStore }: { onStore: () => void }) { return <div className="rounded-xl border border-dashed px-6 py-14 text-center"><p className="text-sm">先啟動一個支援的模型。</p><p className="mt-2 text-xs text-muted-foreground">模型就緒後，就能在這裡直接使用。</p><Button className="mt-5" variant="outline" onClick={onStore}>前往商店</Button></div>; }
