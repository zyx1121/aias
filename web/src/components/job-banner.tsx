"use client";

import { useState } from "react";
import { ArrowRight, Check, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { jobNotifications, launchProgress } from "@/lib/model-launch";
import type { Recipe, Status } from "@/lib/api";

export function JobBanner({ status, recipes, now, onUse, onModels, onCancel }: {
  status: Status | null; recipes: Recipe[]; now: number;
  onUse: (alias: string) => void; onModels: () => void; onCancel: (id: string) => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const jobs = jobNotifications(status?.jobs ?? [], status?.deployments ?? [], dismissed, now);
  if (!jobs.length) return null;
  return <div className="mb-8 space-y-4 rounded-xl border p-4" aria-live="polite" aria-label="模型工作進度">
    {jobs.map(job => {
      const model = status?.deployments.find(item => item.alias === job.alias);
      const title = model?.title ?? recipes.find(recipe => recipe.id === job.alias)?.title ?? job.alias;
      const launching = job.kind === "install" || job.kind === "start";
      const running = job.state === "running";
      const ready = launching && job.state === "done" && model?.ready;
      const label = launching ? launchProgress(job, model) : job.kind === "stop" ? "正在停止模型" : "正在處理你的請求";
      return <div key={job.job_id} className="flex flex-wrap items-center gap-3">
        {running ? <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" /> : ready ? <Check className="size-4 shrink-0" /> : <X className="size-4 shrink-0" />}
        <div className="min-w-0 flex-1 basis-40"><p className="break-words text-sm">{title}</p><p className="mt-1 text-xs text-muted-foreground">{label}</p></div>
        <div className="flex flex-wrap items-center gap-1">
          {launching && (ready || running) && <Button variant={ready ? "default" : "outline"} size="sm" onClick={() => onUse(job.alias)}>{ready ? "開始使用" : "前往工作台"}<ArrowRight /></Button>}
          {launching && job.state === "error" && <Button variant="outline" size="sm" onClick={onModels}>查看模型</Button>}
          {running ? <Button variant="ghost" size="sm" onClick={() => onCancel(job.job_id)}>取消</Button> : <Button variant="ghost" size="icon-sm" aria-label={`關閉 ${title} 通知`} onClick={() => setDismissed(previous => new Set(previous).add(job.job_id))}><X /></Button>}
        </div>
      </div>;
    })}
  </div>;
}
