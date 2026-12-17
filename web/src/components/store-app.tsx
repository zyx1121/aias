"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, KeyRound, LoaderCircle, Square, Terminal, X } from "lucide-react";
import { TaskShell } from "@/components/task-shell";
import { cornerLink } from "@/components/corners";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardActions, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CatalogBrowser } from "@/components/catalog-browser";
import { StatusStrip } from "@/components/status-panel";
import { CopyButton } from "@/components/copy-button";
import { inferenceCommand } from "@/lib/inference-command";
import { legacyAvailability } from "@/lib/legacy-availability";
import { Workspace } from "@/components/workspace";
import { ApplicationCard, ApplicationProgress } from "@/components/applications";
import { applicationPage, installedItems, type Application } from "@/lib/applications";
import { JobBanner } from "@/components/job-banner";
import { MakeApp } from "@/components/make-app";
import { orderDeployments, workspaceMode, workspaceModes, type WorkspaceMode } from "@/lib/model-launch";
import { api, post, mib, phaseLabels, errorMessage, type Job, type Recipe, type Status, type Plan, offlineMessage, Unreachable } from "@/lib/api";

const views = {
  store: { title: "商店" },
  mine: { title: "我的" },
  make: { title: "製作" },
} as const;
type View = keyof typeof views;
type MakeMode = "app" | WorkspaceMode;
const makeModes: {id: MakeMode; label: string}[] = [{id: "app", label: "應用"}, ...workspaceModes.map(mode => ({id: mode.id, label: mode.label}))];
/** Page addresses, old ones included: #models and #status were merged into My (#mine), #workspace into Make (#make). */
const addresses: Record<string, View> = {store: "store", mine: "mine", make: "make", models: "mine", status: "mine", workspace: "make"};

export function StoreApp() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [view, setView] = useState<View>("store");
  const [makeMode, setMakeMode] = useState<MakeMode>("app");
  const go = useCallback((next: View) => { setView(next); if (window.location.hash !== `#${next}`) window.history.pushState(null, "", `#${next}`); window.scrollTo({ top: 0 }); }, []);
  useEffect(() => {
    const follow = () => { const hash = window.location.hash.slice(1); const next = addresses[hash]; if (!next) return; setView(next); if (hash === "workspace") setMakeMode("chat"); if (hash !== next) window.history.replaceState(null, "", `#${next}`); };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [planRecipe, setPlanRecipe] = useState<Recipe | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [preferredModel, setPreferredModel] = useState("");
  const [workspaceRequest, setWorkspaceRequest] = useState(0);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [applications, setApplications] = useState<Application[] | null>(null);
  const [startedApps, setStartedApps] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{id?: string; at: number}>({at: 0});
  const refreshing = useRef(false);
  const catalogCache = useRef<{at: number; recipes: Recipe[]}>({at: 0, recipes: []});
  const legacyPlans = useRef<{at: number; signature: string; values: Record<string, string>}>({at: 0, signature: "", values: {}});

  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const [next, appCatalog] = await Promise.all([api<Status>("status"), api<{applications: Application[]}>("apps").catch(() => null)]);
      if (appCatalog) setApplications(appCatalog.applications);
      if (Date.now() - catalogCache.current.at > 30000 || (next.catalog_size !== undefined && next.catalog_size !== catalogCache.current.recipes.length)) {
        const catalog = await api<{ recipes: Recipe[]; downloads?: Record<string, number> }>("recipes");
        // Older native servers use an operator-refreshed metadata snapshot.
        const downloads: Record<string, number> = catalog.downloads ?? await fetch("/catalog-popularity.json").then(response => response.ok ? response.json() : {}).catch(() => ({}));
        const rows = catalog.recipes.map(recipe => ({ ...recipe, downloads: downloads[recipe.hf_repo] }));
        catalogCache.current = {at: Date.now(), recipes: rows};
        setRecipes(rows);
      }
      if (!next.availability) {
        const signature = JSON.stringify([next.deployments, next.jobs, next.gpu_error, catalogCache.current.recipes.length]);
        if (signature !== legacyPlans.current.signature || Date.now() - legacyPlans.current.at > 30000) {
          legacyPlans.current = {at: Date.now(), signature, values: await legacyAvailability(next, catalogCache.current.recipes, id => post<Plan>("plan", { recipe_id: id }))};
        }
        next.availability = legacyPlans.current.values;
      }
      setStatus(next); setUpdatedAt(Date.now()); setConnected(true); setError(current => current === offlineMessage ? "" : current);
    } catch (e) { setConnected(false); setError(e instanceof TypeError || e instanceof Unreachable ? offlineMessage : errorMessage(e)); }
    finally { refreshing.current = false; }
  }, []);

  useEffect(() => {
    let live = true;
    const bootstrap = async () => {
      try {
        // Discard obsolete launcher links without accepting a management key.
        const address = addresses[window.location.hash.slice(1)];
        if (address) { setView(address); if (window.location.hash === "#workspace") setMakeMode("chat"); }
        if (window.location.hash) window.history.replaceState(null, "", address ? `#${address}` : window.location.pathname);
        const session = await api<{ authenticated: boolean }>("session");
        if (live) setAuthenticated(session.authenticated);
      } catch (e) { if (live) { setAuthenticated(false); setError(errorMessage(e)); } }
    };
    void bootstrap();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    const initial = window.setTimeout(() => void refresh(), 0);
    return () => { window.clearInterval(timer); window.clearTimeout(initial); };
  }, [authenticated, refresh]);

  async function action(work: () => Promise<unknown>, update = true) {
    setBusy(true); setError("");
    try { await work(); if (update) await refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  async function preview(recipe: Recipe) {
    if (busy) return;
    setRecipes(previous => previous.some(item => item.id === recipe.id) ? previous : [...previous, recipe]);
    setBusy(true); setError("");
    try {
      const nextPlan = await post<Plan>("plan", { recipe_id: recipe.id });
      if (nextPlan.fits) {
        const deployment = status?.deployments.find(d => d.recipe_id === recipe.id);
        const job = await (deployment?.installed ? post<Job>(`deployments/${deployment.alias}/start`, { evict: false }) : post<Job>("install", { recipe_id: recipe.id, start: true, evict: false }));
        followLaunch(job);
        setPlanRecipe(null);
        await refresh();
      } else {
        setPlanRecipe(recipe); setPlan(nextPlan);
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function install(start: boolean, evict: boolean) {
    if (!planRecipe) return;
    const recipe = planRecipe;
    const deployment = status?.deployments.find(d => d.recipe_id === recipe.id);
    await action(async () => {
      const job = await (deployment?.installed && start ? post<Job>(`deployments/${deployment.alias}/start`, { evict }) : post<Job>("install", { recipe_id: recipe.id, start, evict }));
      followLaunch(job);
      setPlanRecipe(null);
    });
  }

  async function startApplication(app: Application) {
    setStartedApps(ids => new Set(ids).add(app.id));
    const popup = window.open(applicationPage(app.id), "_blank");
    if (popup) popup.opener = null;
    await action(async () => {
      try { await post(`apps/${app.id}/start`); }
      catch (error) { popup?.close(); throw error; }
    });
  }

  async function uninstallApplication(id: string) {
    setBusy(true);
    try { await post(`apps/${id}/uninstall`); await refresh(); }
    catch (error) { setError(errorMessage(error)); throw error; }
    finally { setBusy(false); }
  }

  function openWorkspace(id: string) {
    setPreferredModel(status?.deployments.find(model => model.recipe_id === id)?.alias ?? id);
    const model = status?.deployments.find(item => item.alias === id || item.recipe_id === id) ?? recipes.find(recipe => recipe.id === id);
    setWorkspaceRequest(value => value + 1); setMakeMode(workspaceMode(model)); go("make");
  }
  function followLaunch(job: Job) {
    setStatus(previous => previous ? { ...previous, jobs: [job, ...previous.jobs.filter(item => item.job_id !== job.job_id)] } : previous);
    setUpdatedAt(Date.now());
    openWorkspace(job.alias);
  }
  const modelEndpoint = (alias: string) => status?.domain ? `https://${alias}.${status.domain}/v1` : `${typeof window !== "undefined" ? window.location.origin : ""}/v1`;

  const managed = installedItems(orderDeployments(status?.deployments ?? []), applications ?? []);
  const editApplication = (id: string) => { setEditing({id, at: Date.now()}); setMakeMode("app"); go("make"); };
  const appActions = {busy, onEdit: editApplication, onStart: (app: Application) => { void startApplication(app); }, onStop: (id: string) => { void action(() => post(`apps/${id}/stop`)); }, onUninstall: uninstallApplication};
  const current = views[view];
  return <TaskShell title={current.title} centered={!authenticated} lang="zh-TW" wide actions={<>
    {authenticated && (Object.entries(views) as [View, typeof views[View]][]).map(([id, item]) => <button key={id} type="button" className={cornerLink} aria-current={view === id ? "page" : undefined} onClick={() => { if (id === "make" && view === "make" && makeMode === "app") setEditing({at: Date.now()}); go(id); }}>{item.title}</button>)}
  </>}>
    {error && <div role="alert" className="mb-6 flex items-start justify-between gap-4 rounded-xl border p-4 text-sm"><p className="min-w-0 break-words">{error}</p><Button variant="ghost" size="icon-sm" aria-label="關閉訊息" onClick={() => setError("")}><X /></Button></div>}
    {authenticated === null ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />連線中</p> : !authenticated ? <form className="mx-auto w-full max-w-sm space-y-5" onSubmit={e => { e.preventDefault(); void action(async () => { await post("session", { username, password }); setPassword(""); setAuthenticated(true); }); }}>
      <KeyRound className="size-6" /><h1 className="text-2xl font-medium">登入 AI App Store</h1>
      <label className="block space-y-2"><span className="text-sm">帳號</span><Input name="username" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required /></label>
      <label className="block space-y-2"><span className="text-sm">密碼</span><Input name="password" autoComplete="current-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
      <Button type="submit" disabled={busy || !username || !password} className="w-full">{busy ? "登入中" : "登入"}</Button>
    </form> : <>
      {view !== "make" && <ApplicationProgress apps={applications ?? []} started={startedApps} onDismiss={id => setStartedApps(ids => { const next = new Set(ids); next.delete(id); return next; })} />}
      <JobBanner status={status} recipes={recipes} now={updatedAt} onUse={openWorkspace} onModels={() => go("mine")} onCancel={id => void action(() => api(`jobs/${id}`, { method: "DELETE" }))} />
      <div hidden={view !== "make"} className="space-y-6">
        <div className="flex gap-1" aria-label="製作類型">{makeModes.map(mode => <Button key={mode.id} variant={makeMode === mode.id ? "secondary" : "ghost"} aria-pressed={makeMode === mode.id} onClick={() => setMakeMode(mode.id)}>{mode.label}</Button>)}</div>
        <div hidden={makeMode !== "app"}><MakeApp key={editing.at} editing={editing} onChanged={() => void refresh()} apps={(applications ?? []).filter(app => app.made)} actions={appActions} /></div>
        {makeMode !== "app" && <Workspace status={status} recipes={recipes} mode={makeMode} preferredModel={preferredModel} request={workspaceRequest} onStore={() => go("store")} onModels={() => go("mine")} onRefresh={refresh} />}
      </div>
      <div hidden={view !== "store"}><CatalogBrowser applications={applications} onStartApp={app => void startApplication(app)} onStopApp={id => void action(() => post(`apps/${id}/stop`))} onUninstallApp={uninstallApplication} onEditApp={editApplication} recipes={recipes} status={status} busy={busy} active={view === "store"} onPreview={recipe => void preview(recipe)} onUse={openWorkspace} /></div>
      {view === "mine" && <section className="space-y-5" aria-label="我的模型與應用"><StatusStrip status={status} connected={connected} onLogout={() => void action(async () => { await api("session", { method: "DELETE" }); setAuthenticated(false); setStatus(null); setConnected(null); setApplications(null); }, false)} />{!managed.length && <Empty onStore={() => go("store")} />}<div className="space-y-4">{managed.map(item => { if (item.kind === "application") return <ApplicationCard key={`app:${item.id}`} app={item.app} installedView {...appActions} />; const d = item.model; return <Card key={`model:${d.alias}`}><CardContent className="flex flex-col gap-4"><div><h3 className="text-sm font-medium">{d.title}</h3><p className="mt-1 text-xs text-muted-foreground">{phaseLabels[d.phase]}，{mib(d.engine === "openvino" ? d.ram_mib : d.vram_mib)}{d.active_requests ? `，${d.active_requests} 個請求` : ""}</p></div>{d.error && <p className="break-words text-xs text-muted-foreground">{d.error}</p>}{d.ready && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-xs">{modelEndpoint(d.alias)}</code><div className="flex items-center gap-1"><CopyButton variant="ghost" size="icon-sm" label={`複製 ${d.title} endpoint`} value={() => modelEndpoint(d.alias)} onError={setError} /><CopyButton variant="ghost" size="sm" label={`複製 ${d.title} 測試指令`} icon={<Terminal />} value={() => api<{ key: string }>("api-key").then(({ key }) => inferenceCommand(d, modelEndpoint(d.alias), key, /Windows/i.test(navigator.userAgent) ? "powershell" : "posix"))} onError={setError}>測試指令</CopyButton></div></div>}<CardActions>{d.ready || d.phase === "unhealthy" ? <><Button size="sm" variant="outline" disabled={busy || d.active_requests > 0} onClick={() => void action(() => post(`deployments/${d.alias}/stop`))}><Square />停止</Button>{d.ready && <Button size="sm" onClick={() => openWorkspace(d.alias)}>使用</Button>}</> : <Button size="sm" disabled={busy || ["installing", "starting", "stopping"].includes(d.phase)} onClick={() => { const recipe = recipes.find(r => r.id === d.recipe_id); if (recipe) void preview(recipe); }}>{d.installed ? "啟動" : "重試安裝"}</Button>}</CardActions></CardContent></Card>; })}</div></section>}
    </>}

    <Dialog open={!!planRecipe} onOpenChange={open => { if (!open) setPlanRecipe(null); }}><DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>{planRecipe?.title}</DialogTitle><DialogDescription>確認這次安裝與啟動所需的資源。</DialogDescription></DialogHeader>{!plan ? <p className="flex items-center gap-2 py-6 text-sm"><LoaderCircle className="size-4 animate-spin" />正在計算資源</p> : <div className="space-y-5"><dl className="grid grid-cols-2 gap-4 text-sm"><div><dt className="text-xs text-muted-foreground">{planRecipe?.engine === "openvino" ? "模型記憶體" : "模型 VRAM"}</dt><dd className="mt-1 font-mono">{mib(plan.need_mib)}</dd></div><div><dt className="text-xs text-muted-foreground">目前可用預算</dt><dd className="mt-1 font-mono">{mib(Math.max(0, plan.free_mib))}</dd></div><div><dt className="text-xs text-muted-foreground">預估磁碟需求</dt><dd className="mt-1 font-mono">{mib(plan.disk_mib)}</dd></div><div><dt className="text-xs text-muted-foreground">授權</dt><dd className="mt-1 break-words">{planRecipe?.license}</dd></div></dl>{plan.fits ? <p className="flex items-center gap-2 text-sm"><Check className="size-4" />目前資源足夠。</p> : plan.can_fit ? <div className="rounded-lg border p-3 text-sm">{plan.evict.length > 0 && <><p>需要先停止以下模型：</p><p className="mt-2 font-mono text-xs">{plan.evict.join("、")}</p></>}{plan.yield_apps && <p className={plan.evict.length > 0 ? "mt-2 text-muted-foreground" : ""}>閒置的應用會改用 CPU，讓出顯示卡記憶體{plan.yield_mib ? ` ${mib(plan.yield_mib)}` : ""}。</p>}</div> : <p className="text-sm text-muted-foreground">{plan.reason}</p>}<a href={`https://huggingface.co/${planRecipe?.hf_repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline">閱讀模型卡與授權<ArrowUpRight className="size-3" /></a></div>}<DialogFooter>{planRecipe && !status?.deployments.find(d => d.recipe_id === planRecipe.id)?.installed && <Button variant="outline" disabled={!plan || busy} onClick={() => void install(false, false)}>僅安裝</Button>}<Button disabled={!plan?.can_fit || busy} onClick={() => void install(true, !plan?.fits && (plan?.evict.length ?? 0) > 0)}>{busy ? "處理中" : !plan?.fits && plan?.can_fit && plan.evict.length > 0 ? "停止上述模型並啟動" : status?.deployments.find(d => d.recipe_id === planRecipe?.id)?.installed ? "啟動" : "安裝並啟動"}</Button></DialogFooter></DialogContent></Dialog>
  </TaskShell>;
}

export function Empty({ onStore }: { onStore: () => void }) { return <div className="rounded-xl border border-dashed px-6 py-14 text-center"><p className="text-sm">先啟動一個支援的模型。</p><p className="mt-2 text-xs text-muted-foreground">模型就緒後，就能在這裡直接使用。</p><Button className="mt-5" variant="outline" onClick={onStore}>前往商店</Button></div>; }
