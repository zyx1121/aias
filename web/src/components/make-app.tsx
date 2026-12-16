"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, post } from "@/lib/api";
import { launchAllowed, type Application } from "@/lib/applications";

type Turn = {role: "user" | "assistant"; text: string};
type Made = {id: string; title: string; reply: string};

/** Mounted again (by key) for each new app or edit. Say what you want on the left, use the app on the right. The app is a front end; the store's chat model is its back end. */
export function MakeApp({ editing, onChanged }: { editing: {id?: string; at: number}; onChanged: () => void }) {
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
        setTurns(made.requests.flatMap((text, index) => [{role: "user" as const, text}, {role: "assistant" as const, text: index ? "改好了。" : "做好了，右邊可以直接用。"}]));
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
      await open(made.id);
    } catch (e) { setError(errorMessage(e)); setTurns(rows => rows.slice(0, -1)); setDraft(prompt); }
    finally { setMaking(false); }
  }

  const input = (placeholder: string, rows: number) => <Textarea aria-label={placeholder} placeholder={placeholder} rows={rows} value={draft} disabled={making} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.keyCode !== 229) e.currentTarget.form?.requestSubmit(); }} />;
  const alert = error && <p role="alert" className="text-sm">{error}</p>;

  if (!turns.length) return <form onSubmit={send} className="mx-auto mt-16 w-full max-w-2xl space-y-4">
    <h2 className="text-2xl font-medium">想做什麼應用？</h2>
    {input("例如：貼上會議逐字稿，列出決定和待辦，待辦可以下載。", 5)}
    {alert}
    <div className="flex justify-end"><Button type="submit" disabled={making || !draft.trim()}>{making ? <><LoaderCircle className="motion-safe:animate-spin" />正在做</> : "開始做"}</Button></div>
  </form>;

  return <div className="grid gap-6 lg:h-[calc(100vh-13rem)] lg:grid-cols-[22rem_1fr]">
    <section aria-label="對話" className="flex min-h-0 flex-col gap-4">
      <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        {turns.map((turn, index) => <li key={index} className={turn.role === "user" ? "ml-8 rounded-xl bg-muted px-4 py-3 text-sm" : "px-1 text-sm"}>{turn.text}</li>)}
        {making && <li className="flex items-center gap-2 px-1 text-sm text-muted-foreground"><LoaderCircle className="size-4 motion-safe:animate-spin" />{id ? "正在改" : "正在做"}</li>}
      </ol>
      {alert}
      <form onSubmit={send} className="flex items-end gap-2">{input("想改什麼？", 2)}<Button type="submit" variant="outline" disabled={making || !draft.trim()}>送出</Button></form>
    </section>
    <section aria-label={title || "應用"} className="flex min-h-screen flex-col gap-3 lg:min-h-0">
      <p className="text-sm"><span className="font-medium">{title}</span><span className="ml-3 text-muted-foreground">用商店的聊天模型</span></p>
      {frame ? <iframe title={title} src={frame} className="min-h-0 w-full flex-1 rounded-xl border bg-background" /> : <div className="flex flex-1 items-center justify-center rounded-xl border text-sm text-muted-foreground"><LoaderCircle className="mr-2 size-4 motion-safe:animate-spin" />正在啟動</div>}
    </section>
  </div>;
}
