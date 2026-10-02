"use client";
import { useState } from "react";
import { ArrowUpRight, Check, Download, Heart, LoaderCircle, Play, Square, Trash2, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mib } from "@/lib/api";
import { applicationBusy, applicationPage, applicationPhases, orderApplications, type Application } from "@/lib/applications";

export function Applications({ apps, query, busy, onStart, onStop, onUninstall }: {apps: Application[]; query: string; busy: boolean; onStart: (app: Application) => void; onStop: (id: string) => void; onUninstall: (id: string) => Promise<void>}) {
  const [removing, setRemoving] = useState<Application | null>(null);
  const filtered = orderApplications(apps, query);
  return <section aria-label="應用商店" className="space-y-4">
    {!filtered.length && <p className="py-12 text-center text-sm text-muted-foreground">沒有符合的應用。</p>}
    <div className="grid gap-4 md:grid-cols-2">{filtered.map(app => <Card key={app.id}><CardContent className="flex h-full flex-col gap-4 pt-5">
      <div className="flex items-start justify-between gap-4"><div className="min-w-0"><h3 className="text-sm font-medium">{app.title}</h3><a href={`https://huggingface.co/spaces/${app.space}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">{app.space.split("/")[0]}<ArrowUpRight className="size-3" /></a></div><span className="flex items-center gap-1 text-xs text-muted-foreground" title="Hugging Face 喜歡數"><Heart className="size-3" />{app.likes.toLocaleString()}</span></div>
      <p className="text-sm text-muted-foreground">{app.description}</p>
      {(app.installed || applicationBusy(app) || app.error) && <p className="flex items-center gap-2 text-xs" role="status">{applicationBusy(app) && <LoaderCircle className="size-3 motion-safe:animate-spin" />}{app.error ?? applicationPhases[app.phase]}</p>}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t pt-4"><span className="text-xs text-muted-foreground">{app.runtime} · 記憶體 {mib(app.ram_mib)}</span><div className="flex flex-wrap gap-1">
        {app.phase === "ready" ? <><Button size="icon-sm" variant="ghost" aria-label={`停止 ${app.title}`} disabled={busy || app.active_requests > 0} onClick={() => onStop(app.id)}><Square /></Button><a href={applicationPage(app.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({size: "sm"})}>開啟<ArrowUpRight /></a></> : applicationBusy(app) ? <Button size="sm" variant="outline" disabled={busy || app.phase === "stopping"} onClick={() => onStop(app.id)}>取消</Button> : <Button size="sm" disabled={busy} onClick={() => onStart(app)}>{app.installed ? <><Play />啟動</> : <><Download />安裝</>}</Button>}
        {(app.installed || app.phase === "error") && !applicationBusy(app) && app.phase !== "ready" && <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`移除 ${app.title}`} onClick={() => setRemoving(app)}><Trash2 /></Button>}
      </div></div>
    </CardContent></Card>)}</div>
    <Dialog open={!!removing} onOpenChange={open => { if (!open) setRemoving(null); }}><DialogContent><DialogHeader><DialogTitle>移除 {removing?.title}</DialogTitle><DialogDescription>會刪除這個應用的執行環境、模型快取與暫存輸出。之後可以重新安裝。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRemoving(null)}>取消</Button><Button disabled={busy} onClick={() => { if (removing) void onUninstall(removing.id).then(() => setRemoving(null)).catch(() => {}); }}>移除</Button></DialogFooter></DialogContent></Dialog>
  </section>;
}

export function ApplicationProgress({ apps, now }: {apps: Application[]; now: number}) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const key = (app: Application) => `${app.id}:${app.finished}`;
  const notices = apps.filter(app => applicationBusy(app) || (app.finished && now - app.finished < 600000 && ["ready", "error"].includes(app.phase) && !dismissed.has(key(app))));
  if (!notices.length) return null;
  return <div className="mb-6 space-y-3 rounded-xl border p-4" aria-label="應用工作進度" aria-live="polite">{notices.map(app => <div key={app.id} className="flex flex-wrap items-center gap-3">{applicationBusy(app) ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : app.phase === "ready" ? <Check className="size-4" /> : <X className="size-4" />}<div className="flex-1"><p className="text-sm">{app.title}</p><p className="mt-1 text-xs text-muted-foreground">{app.error ?? applicationPhases[app.phase]}</p></div>{app.phase === "ready" && <a href={applicationPage(app.id)} target="_blank" rel="noopener noreferrer" className={buttonVariants({size: "sm"})}>開啟應用<ArrowUpRight /></a>}{!applicationBusy(app) && <Button variant="ghost" size="icon-sm" aria-label={`關閉 ${app.title} 通知`} onClick={() => setDismissed(previous => new Set(previous).add(key(app)))}><X /></Button>}</div>)}</div>;
}
