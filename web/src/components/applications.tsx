"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Download, Heart, LoaderCircle, Play, Square, Trash2, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mib } from "@/lib/api";
import { applicationBusy, applicationPage, applicationPhases, orderApplications, type Application } from "@/lib/applications";
import { useDismissedNotices } from "@/lib/use-dismissed-notices";

type Actions = {busy: boolean; onStart: (app: Application) => void; onStop: (id: string) => void; onUninstall: (id: string) => Promise<void>; onEdit?: (id: string) => void};
export function ApplicationCard({ app, installedView = false, busy, onStart, onStop, onUninstall, onEdit }: Actions & {app: Application; installedView?: boolean}) {
  const [removing, setRemoving] = useState(false);
  return <Card data-application={app.id}><CardContent className="flex h-full flex-col gap-4 pt-5">
    <div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0"><h3 className="text-sm font-medium">{app.title}</h3>{app.made ? <p className="mt-1 text-xs text-muted-foreground">你做的</p> : <a href={`https://huggingface.co/spaces/${app.space}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">{app.space.split("/")[0]}<ArrowUpRight className="size-3" /></a>}</div>{!installedView && !app.made && <span className="flex items-center gap-1 text-xs text-muted-foreground" title="Hugging Face 喜歡數"><Heart className="size-3" />{app.likes.toLocaleString()}</span>}</div>
    {!installedView && <p className="text-sm text-muted-foreground">{app.description}</p>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1">{(app.installed || applicationBusy(app) || app.error) && <p className="flex items-center gap-2 text-xs" role="status">{applicationBusy(app) && <LoaderCircle className="size-3 motion-safe:animate-spin" />}{app.error ?? applicationPhases[app.phase]}</p>}<p className="text-xs text-muted-foreground">{installedView ? "應用 · " : ""}{app.runtime} · 記憶體 {mib(app.ram_mib)}</p></div>
      <div className="flex flex-wrap gap-2">
        {app.made && onEdit && !applicationBusy(app) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit(app.id)}>修改</Button>}{app.phase === "ready" ? <><Button size="sm" variant="outline" aria-label={`停止 ${app.title}`} disabled={busy || app.active_requests > 0} onClick={() => onStop(app.id)}><Square />停止</Button><a href={applicationPage(app.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({size: "sm"})}>開啟<ArrowUpRight /></a></> : applicationBusy(app) ? <Button size="sm" variant="outline" disabled={busy || app.phase === "stopping"} onClick={() => onStop(app.id)}>取消</Button> : <Button size="sm" disabled={busy} onClick={() => onStart(app)}>{app.installed ? <><Play />啟動</> : <><Download />{app.phase === "error" ? "重試安裝" : "安裝"}</>}</Button>}
        {(app.installed || app.phase === "error") && !applicationBusy(app) && app.phase !== "ready" && <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`移除 ${app.title}`} onClick={() => setRemoving(true)}><Trash2 /></Button>}
      </div>
    </div>
    <Dialog open={removing} onOpenChange={setRemoving}><DialogContent><DialogHeader><DialogTitle>移除 {app.title}</DialogTitle><DialogDescription>會刪除這個應用的模型快取與暫存輸出。之後可以重新安裝。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRemoving(false)}>取消</Button><Button disabled={busy} onClick={() => void onUninstall(app.id).then(() => setRemoving(false)).catch(() => {})}>移除</Button></DialogFooter></DialogContent></Dialog>
  </CardContent></Card>;
}

export function Applications({ apps, query, ...actions }: Actions & {apps: Application[]; query: string}) {
  const [visible, setVisible] = useState(24);
  const sentinel = useRef<HTMLDivElement>(null);
  const filtered = orderApplications(apps, query);
  useEffect(() => { const timer = setTimeout(() => setVisible(24), 0); return () => clearTimeout(timer); }, [query]);
  useEffect(() => {
    const target = sentinel.current;
    if (!target || visible >= filtered.length) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(count => count + 24); }, {rootMargin: "300px"});
    observer.observe(target); return () => observer.disconnect();
  }, [visible, filtered.length]);
  return <section aria-label="應用商店" className="space-y-4">
    {!filtered.length && <p className="py-12 text-center text-sm text-muted-foreground">沒有符合的應用。</p>}
    <div className="grid gap-4 md:grid-cols-2">{filtered.slice(0, visible).map(app => <ApplicationCard key={app.id} app={app} {...actions} />)}</div>
    {visible < filtered.length && <div ref={sentinel} className="text-center"><Button variant="ghost" onClick={() => setVisible(count => count + 24)}>載入更多應用</Button></div>}
  </section>;
}

export function ApplicationProgress({ apps, now }: {apps: Application[]; now: number}) {
  const { dismissed, dismiss } = useDismissedNotices();
  const key = (app: Application) => `app:${app.id}:${app.finished}`;
  const notices = apps.filter(app => applicationBusy(app) || (app.finished && now - app.finished < 600000 && ["ready", "error"].includes(app.phase) && !dismissed.has(key(app))));
  if (!notices.length) return null;
  return <div className="mb-6 space-y-3 rounded-xl border p-4" aria-label="應用工作進度" aria-live="polite">{notices.map(app => <div key={app.id} className="flex flex-wrap items-center gap-3">{applicationBusy(app) ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : app.phase === "ready" ? <Check className="size-4" /> : <X className="size-4" />}<div className="flex-1"><p className="text-sm">{app.title}</p><p className="mt-1 text-xs text-muted-foreground">{app.error ?? applicationPhases[app.phase]}</p></div>{app.phase === "ready" && <a href={applicationPage(app.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({size: "sm"})}>開啟應用<ArrowUpRight /></a>}{!applicationBusy(app) && <Button variant="ghost" size="icon-sm" aria-label={`關閉 ${app.title} 通知`} onClick={() => dismiss(key(app))}><X /></Button>}</div>)}</div>;
}
