"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApplicationCard } from "@/components/applications";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, post } from "@/lib/api";
import { launchAllowed, type Application } from "@/lib/applications";

type Turn = {role: "user" | "assistant"; text: string};
type Made = {id: string; title: string; reply: string; startError?: string};
type CardActions = Omit<React.ComponentProps<typeof ApplicationCard>, "app" | "installedView">;

/** Ideas that work with a text chat model as the back end. */
const ideas = [
  {label: "單字卡", prompt: "單字卡：輸入一個英文單字，給中文解釋和 2 個英文例句，例句附中文翻譯。"},
  {label: "會議記錄整理", prompt: "會議記錄整理：貼上會議記錄，整理出決議和待辦事項，待辦寫出負責人。"},
  {label: "文章重點", prompt: "文章重點：貼上一段文章，整理成 3 點重點和一句話摘要。"},
  {label: "信件改寫", prompt: "信件改寫：貼上信件草稿，改成禮貌、清楚的正式信件。"},
];

/** Mounted again (by key) for each new app or edit. Say what you want on the left, use the app on the right. The app is a front end; the store's chat model is its back end. */
export function MakeApp({ editing, onChanged, apps, actions }: { editing: {id?: string; at: number}; onChanged: () => void; apps: Application[]; actions: CardActions }) {
  const [id, setID] = useState<string>();
  const [title, setTitle] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [making, setMaking] = useState(false);
  const [frame, setFrame] = useState("");
  const [error, setError] = useState("");
  const live = useRef(0);

  async function open(appID: string) {
    const run = ++live.current; setFrame("");
    for (let i = 0; i < 120 && run === live.current; i++) {
      const app = (await api<{applications: Application[]}>("apps")).applications.find(row => row.id === appID);
      if (app?.phase === "error") throw new Error(app.error || "應用沒有啟動，請再說一次想要什麼。");
      if (app?.phase === "stopped" && i > 5) await post(`apps/${appID}/start`);
      if (app?.phase === "ready") {
        const launch = await post<{url: string}>(`apps/${appID}/launch`);
        if (!launchAllowed(launch.url, appID, window.location)) throw new Error("應用網址不正確。");
        if (run === live.current) setFrame(launch.url);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }

  useEffect(() => {
    if (!editing.id) return;
    const appID = editing.id;
    void (async () => {
      try {
        const made = await api<{id: string; title: string; requests: string[]}>(`make/${appID}`);
        setID(made.id); setTitle(made.title);
        setTurns(made.requests.flatMap((text, index) => [{role: "user" as const, text}, {role: "assistant" as const, text: index ? "改好了。" : "做好了。"}]));
        await open(made.id);
      } catch (e) { setError(errorMessage(e)); }
    })();
  }, [editing]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const prompt = draft.trim(); if (!prompt || making) return;
    setMaking(true); setError(""); setDraft(""); setTurns(rows => [...rows, {role: "user", text: prompt}]);
    try {
      const made = await post<Made>("make", id ? {prompt, id} : {prompt});
      setID(made.id); setTitle(made.title); setTurns(rows => [...rows, {role: "assistant", text: made.reply}]); onChanged();
      if (made.startError) { setError(made.startError); return; }
      await open(made.id);
    } catch (e) { setError(errorMessage(e)); setTurns(rows => rows.slice(0, -1)); setDraft(prompt); }
    finally { setMaking(false); }
  }

  const input = (label: string, rows: number, placeholder?: string) => <Textarea aria-label={label} placeholder={placeholder} rows={rows} value={draft} disabled={making} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.keyCode !== 229) e.currentTarget.form?.requestSubmit(); }} />;
  const alert = error && <p role="alert" className="text-sm">{error}</p>;

  if (!turns.length) return <div className="w-full max-w-2xl space-y-10">
    <form onSubmit={send} className="space-y-4">
      {input("想做什麼應用？", 4, `例如：${ideas[0].prompt}`)}
      <div className="flex flex-wrap gap-2">{ideas.map(idea => <Button key={idea.label} type="button" size="sm" variant="outline" className="pointer-coarse:min-h-10" disabled={making} onClick={() => setDraft(idea.prompt)}>{idea.label}</Button>)}</div>
      {alert}
      <Button type="submit" className="w-full sm:ml-auto sm:flex sm:w-auto" disabled={making || !draft.trim()}>{making ? <><LoaderCircle className="motion-safe:animate-spin" />製作中…</> : "開始做"}</Button>
      <p className="text-xs text-muted-foreground">按開始做，大約 20 秒就能用。</p>
    </form>
    {apps.length > 0 && <section aria-label="你做的應用" className="space-y-4"><h2 className="text-sm font-medium">你做的應用</h2><div className="grid gap-4">{apps.map(app => <ApplicationCard key={app.id} app={app} {...actions} />)}</div></section>}
  </div>;

  return <div className="grid gap-6 lg:h-[calc(100vh-13rem)] lg:grid-cols-[22rem_1fr]">
    <section aria-label="對話" className="flex min-h-0 flex-col gap-4">
      <ol className="max-h-64 min-h-0 flex-1 space-y-3 overflow-y-auto lg:max-h-none">
        {turns.map((turn, index) => <li key={index} className={turn.role === "user" ? "ml-8 rounded-xl bg-muted px-4 py-3 text-sm" : "px-1 text-sm"}>{turn.text}</li>)}
        {making && <li className="flex items-center gap-2 px-1 text-sm text-muted-foreground"><LoaderCircle className="size-4 motion-safe:animate-spin" />{id ? "修改中…" : "製作中…"}</li>}
      </ol>
      {alert}
      <form onSubmit={send} className="flex items-end gap-2 [&>textarea]:flex-1">{input("想改什麼？", 2, "想改什麼？")}<Button type="submit" variant="outline" disabled={making || !draft.trim()}>送出</Button></form>
    </section>
    <section aria-label={title || "應用"} className="order-first flex h-(--made-app-height) flex-col gap-3 lg:order-none lg:h-auto lg:min-h-0">
      <p className="text-sm font-medium">{title}</p>
      {frame ? <iframe title={title} src={frame} className="min-h-0 w-full flex-1 rounded-xl border bg-background" /> : <div className="flex flex-1 items-center justify-center rounded-xl border text-sm text-muted-foreground"><LoaderCircle className="mr-2 size-4 motion-safe:animate-spin" />啟動中…</div>}
    </section>
  </div>;
}
