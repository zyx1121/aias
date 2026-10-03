"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { TaskShell } from "@/components/task-shell";
import { buttonVariants } from "@/components/ui/button";
import { api, errorMessage, post } from "@/lib/api";
import { applicationPhases, type Application } from "@/lib/applications";

export default function ApplicationLaunch() {
  const [title, setTitle] = useState("開啟應用");
  const [phase, setPhase] = useState("preparing");
  const [error, setError] = useState("");
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id") ?? "";
    let live = true; let timer: ReturnType<typeof setTimeout>; let seenActive = false; let stoppedChecks = 0;
    async function poll() {
      try {
        if (!/^[a-z0-9-]+$/.test(id)) throw new Error("找不到這個應用。");
        const response = await api<{applications: Application[]}>("apps");
        if (!live) return;
        const app = response.applications.find(row => row.id === id);
        if (!app) throw new Error("找不到這個應用。");
        setTitle(app.title); setPhase(app.phase === "stopped" && !seenActive ? "preparing" : app.phase);
        if (app.phase === "error") throw new Error(app.error || "啟動未完成，請回商店重試。");
        if (app.phase === "stopped" && (seenActive || ++stoppedChecks > 20)) throw new Error("應用已停止。");
        if (app.phase !== "stopped") seenActive = true;
        if (app.phase === "ready") {
          const launch = await post<{url: string}>(`apps/${id}/launch`);
          const target = new URL(launch.url);
          const allowed = target.hostname === `app-${id}.${window.location.hostname}` && target.protocol === "https:" || target.hostname === "127.0.0.1" && ["127.0.0.1", "localhost"].includes(window.location.hostname) && target.protocol === "http:";
          if (!allowed) throw new Error("應用網址不正確。");
          if (live) window.location.replace(target.href);
          return;
        }
        timer = setTimeout(() => void poll(), 1500);
      } catch (error) { if (live) setError(errorMessage(error)); }
    }
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  return <TaskShell title={title} description="準備完成後會自動開啟應用。" lang="zh-TW"><div className="space-y-6 rounded-xl border p-6">{error ? <p role="alert" className="text-sm">{error}</p> : <p className="flex items-center gap-3 text-sm"><LoaderCircle className="size-4 motion-safe:animate-spin" />{applicationPhases[phase] ?? "正在準備"}</p>}<Link href="/" className={buttonVariants({variant: "outline", size: "sm"})}>返回商店</Link></div></TaskShell>;
}
