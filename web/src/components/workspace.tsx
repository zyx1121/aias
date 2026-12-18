"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUp, Download, ImagePlus, LoaderCircle, Plus, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api, post, errorMessage, fileDataURL, capabilityLabels, phaseLabels, type Recipe, type Job, type Status } from "@/lib/api";
import { workspaceModels, workspaceModes as modes, type WorkspaceMode as Mode, type WorkspaceModel } from "@/lib/model-launch";

/** Use a model directly. The Make page picks the mode; opening a model from My sets the model. */
export function Workspace({ status, recipes, mode, preferredModel, request, onStore, onModels, onRefresh }: { status: Status | null; recipes: Recipe[]; mode: Mode; preferredModel: string; request: number; onStore: () => void; onModels: () => void; onRefresh: () => Promise<void> }) {
  const [selection, setSelection] = useState(() => ({ request, mode, selected: preferredModel }));
  if (selection.request !== request || selection.mode !== mode) setSelection({ request, mode, selected: selection.request !== request ? preferredModel : "" });
  const { selected } = selection;
  const models = workspaceModels(status?.deployments ?? [], recipes, preferredModel, mode);
  const model = models.find(d => d.alias === selected) ?? models[0];
  const active = model && status?.jobs.some(job => job.alias === model.alias && job.state === "running" && ["install", "start"].includes(job.kind));
  const preparing = active || (model && ["queued", "installing", "starting"].includes(model.phase));
  const picker = model && <NativeSelect aria-label="使用的模型" value={model.alias} onChange={e => setSelection({ request, mode, selected: e.target.value })} className="max-w-full">{models.map(d => <NativeSelectOption key={d.alias} value={d.alias}>{d.title}{!d.ready ? `（${phaseLabels[d.phase] ?? "準備中"}）` : ""}</NativeSelectOption>)}</NativeSelect>;
  return <section className={mode === "chat" ? "flex min-h-0 flex-1 flex-col gap-4" : "space-y-6"}>
    {mode !== "chat" && <div className="flex flex-wrap items-center justify-end gap-4">{picker}</div>}
    {model && !model.ready && <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 p-4 text-sm" role="status"><p>{preparing ? "模型準備中" : "模型尚未啟動"}</p>{!preparing && <Button size="sm" variant="outline" onClick={onModels}>前往模型</Button>}</div>}
    {!model ? <div className="rounded-xl border border-dashed px-5 py-16 text-center"><h2 className="text-2xl font-medium">準備好就能開始</h2><p className="mt-3 text-sm text-muted-foreground">先啟動支援{modes.find(m => m.id === mode)?.label}的模型。</p><Button className="mt-6" variant="outline" onClick={onStore}>前往商店</Button></div> : mode === "chat" ? <Chat key={model.alias} model={model} picker={picker} /> : <Generator key={`${mode}-${model.alias}`} mode={mode} model={model} jobs={status?.jobs ?? []} onRefresh={onRefresh} />}
  </section>;
}

type Message = { role: "user" | "assistant"; text: string; image?: string; reasoning?: string };

/** Model output never loads images by itself: an image becomes a link the reader opens. */
const markdownParts = { img: ({ src, alt }: { src?: string | Blob; alt?: string }) => typeof src === "string" && /^https?:/.test(src) ? <a href={src} target="_blank" rel="noopener noreferrer" className="underline">{alt || src}</a> : <span>{alt}</span> };

function Chat({ model, picker }: { model: WorkspaceModel; picker: ReactNode }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Follow new text while the reader is at the bottom; stay put once they scroll up.
  const pinned = useRef(true);
  const follow = () => { const el = list.current; if (el && pinned.current) el.scrollTop = el.scrollHeight; };
  useEffect(() => () => controller.current?.abort(), []);
  useLayoutEffect(follow, [messages, busy]);
  useEffect(() => { const el = list.current; if (!el || !window.ResizeObserver) return; const observer = new ResizeObserver(follow); observer.observe(el); return () => observer.disconnect(); }, []);

  async function submit() {
    if (!model.ready || !prompt.trim() || busy) return;
    const history: Message[] = [...messages, { role: "user", text: prompt.trim(), image: reference || undefined }];
    setMessages([...history, { role: "assistant", text: "" }]);
    setPrompt(""); setReference(""); setBusy(true); setError(""); pinned.current = true;
    const abort = new AbortController(); controller.current = abort;
    let text = "", reasoning = "";
    try {
      const response = await fetch("/api/v1/chat/completions", {
        method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: model.alias, stream: true, max_tokens: thinking ? 1024 : 512, reasoning_effort: thinking ? "medium" : "none", messages: history.map((m, index) => ({ role: m.role, content: m.image && index === history.length - 1 ? [{ type: "text", text: m.text }, { type: "image_url", image_url: { url: m.image } }] : m.text })) }),
      });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error?.message || "模型暫時無法回應。"); }
      if (!response.body) throw new Error("瀏覽器未提供串流回應。");
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      const event = (line: string) => {
        if (!line.startsWith("data:")) return;
        const raw = line.slice(5).trim(); if (!raw || raw === "[DONE]") return;
        const data = JSON.parse(raw);
        if (data.error) throw new Error(data.error.message || "模型回應中斷。");
        const delta = data.choices?.[0]?.delta;
        if (typeof delta?.content === "string") text += delta.content;
        if (typeof delta?.reasoning_content === "string") reasoning += delta.reasoning_content;
        if (typeof delta?.reasoning === "string") reasoning += delta.reasoning;
        setMessages([...history, { role: "assistant", text, reasoning }]);
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
        for (const line of lines) event(line);
        if (done) { event(buffer); break; }
      }
      if (!text && !reasoning) throw new Error("模型沒有回傳內容，請重試。");
    } catch (e) {
      if (!abort.signal.aborted) setError(errorMessage(e));
      if (!text && !reasoning) setMessages(history);
    } finally { setBusy(false); controller.current = null; }
  }

  return <div className="flex min-h-0 flex-1 flex-col gap-3">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1">{picker}</div><div className="flex gap-1"><Button size="sm" variant={thinking ? "secondary" : "ghost"} aria-pressed={thinking} disabled={busy} onClick={() => setThinking(!thinking)}>深入思考</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => { setMessages([]); setError(""); }}><Plus />新對話</Button></div></div>
    <div ref={list} onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }} className="min-h-0 flex-1 space-y-7 overflow-y-auto overscroll-contain rounded-xl border p-4 sm:p-6" aria-live="polite" aria-busy={busy}>
      {!messages.length && <div className="py-14 text-center"><h2 className="text-2xl font-medium">想聊些什麼？</h2><p className="mt-3 text-sm text-muted-foreground">與 {model.title} 開始對話。</p></div>}
      {messages.map((m, i) => <article key={i} className="space-y-3"><p className="text-xs font-medium text-muted-foreground">{m.role === "user" ? "你" : model.title}</p>{m.image && <Image src={m.image} alt="你上傳的圖片" width={256} height={256} unoptimized className="max-h-56 w-auto rounded-lg object-contain" />}{m.reasoning && <details className="rounded-lg border px-3 py-2 text-sm text-muted-foreground"><summary className="cursor-pointer">思考過程</summary><div className="markdown mt-3"><Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>{m.reasoning}</Markdown></div></details>}<div className="markdown break-words text-sm"><Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>{m.text}</Markdown></div>{busy && i === messages.length - 1 && !m.text && <LoaderCircle className="size-4 animate-spin" aria-label="模型正在回應" />}</article>)}
    </div>
    {error && <p role="alert" className="shrink-0 text-sm">{error}</p>}
    <form onSubmit={e => { e.preventDefault(); void submit(); }} className="shrink-0 space-y-3 rounded-xl border p-3">
      {reference && <div className="flex items-center gap-3"><Image src={reference} alt="待送出的圖片" width={64} height={64} unoptimized className="size-16 rounded-lg object-cover" /><Button variant="ghost" size="icon-sm" aria-label="移除圖片" onClick={() => setReference("")}><X /></Button></div>}
      <Textarea aria-label="訊息" placeholder="輸入訊息…" value={prompt} onChange={e => setPrompt(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} rows={2} disabled={busy} className="max-h-40 resize-none border-0 shadow-none focus-visible:ring-0" />
      <div className="flex items-center justify-between gap-3">{model.capabilities.includes("vision") ? <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"><ImagePlus className="size-4" />附加圖片<input type="file" accept="image/png,image/jpeg" className="sr-only" disabled={busy} onChange={e => { const file = e.target.files?.[0]; if (file) void fileDataURL(file).then(setReference).catch(e => setError(errorMessage(e))); e.target.value = ""; }} /></label> : <span className="text-xs text-muted-foreground">Shift + Enter 換行</span>}{busy ? <Button type="button" size="sm" variant="outline" onClick={() => controller.current?.abort()}><Square />停止顯示</Button> : <Button type="submit" size="icon" disabled={!model.ready || !prompt.trim()} aria-label={model.ready ? "送出訊息" : "等待模型就緒"}><ArrowUp /></Button>}</div>
    </form>
  </div>;
}

function Generator({ mode, model, jobs, onRefresh }: { mode: Exclude<Mode, "chat">; model: WorkspaceModel; jobs: Job[]; onRefresh: () => Promise<void> }) {
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [duration, setDuration] = useState(5);
  const [size, setSize] = useState(512);
  const [seed, setSeed] = useState("");
  const [language, setLanguage] = useState("zh");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [jobID, setJobID] = useState("");
  const [submittedJob, setSubmittedJob] = useState<Job | null>(null);
  const job = jobs.find(j => j.job_id === jobID) ?? submittedJob ?? jobs.find(j => j.alias === model.alias && ["generate-image", "generate-audio", "transcription", "diarization"].includes(j.kind));
  const processing = busy || job?.state === "running";
  const isInput = model.capabilities.some(c => c === "transcription" || c === "diarization");
  const result = job?.state === "done" ? job.result : undefined;
  const outputURL = typeof result?.url === "string" && result.url.startsWith("/api/v1/files/") ? result.url : undefined;
  const transcript = typeof result?.text === "string" ? result.text : typeof result?.rttm === "string" ? result.rttm : undefined;

  async function submit() {
    if (!model.ready || processing) return;
    setBusy(true); setError("");
    try {
      let response: Job;
      if (isInput) {
        if (!file || file.size > 64 * 1024 ** 2) throw new Error("請選擇 64 MB 以內的音訊檔案。");
        const form = new FormData(); form.append("model", model.alias); form.append("file", file); form.append("language", language); form.append("traditional", "true");
        if (model.capabilities.includes("diarization")) form.append("operation", "diarization");
        response = await api<Job>("audio/transcriptions", { method: "POST", body: form });
      } else {
        const body = { model: model.alias, prompt, ...(seed ? { seed: Number(seed) } : {}), ...(mode === "image" ? { width: size, height: size, ...(reference ? { image: reference, strength: 0.75 } : {}) } : { duration_s: duration }) };
        response = await post<Job>(mode === "image" ? "images" : "audio/generate", body);
      }
      setJobID(response.job_id); setSubmittedJob(response); await onRefresh();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  return <div className="grid gap-6 lg:grid-cols-2">
    <form className="space-y-5" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <div><h2 className="text-2xl font-medium">{isInput ? "讓聲音變成文字" : mode === "image" ? "把想像變成圖片" : model.capabilities.includes("music") ? "寫下你想聽的音樂" : "創作一段聲音"}</h2><p className="mt-2 text-sm text-muted-foreground">{model.capabilities.map(c => capabilityLabels[c] || c).join("、")}</p></div>
      {isInput ? <><label className="block space-y-2 text-sm"><span>音訊檔案</span><Input type="file" accept="audio/*,video/mp4,video/webm" disabled={processing} onChange={e => setFile(e.target.files?.[0] ?? null)} /><span className="text-xs text-muted-foreground">最大 64 MB，最長 2 小時。可處理長度也受可用 VRAM 限制。</span></label>{model.capabilities.includes("transcription") && <label className="block space-y-2 text-sm"><span>語言</span><NativeSelect value={language} onChange={e => setLanguage(e.target.value)}><NativeSelectOption value="zh">中文，輸出繁體字</NativeSelectOption><NativeSelectOption value="en">English</NativeSelectOption><NativeSelectOption value="ja">日本語</NativeSelectOption></NativeSelect></label>}</> : <>
        <label className="block space-y-2 text-sm"><span>描述</span><Textarea rows={6} maxLength={mode === "image" ? 2000 : 500} placeholder={mode === "image" ? "例如：午後陽光下的台南小巷，底片攝影" : "例如：Gentle piano, warm lo-fi beat, rainy afternoon"} value={prompt} onChange={e => setPrompt(e.target.value)} required disabled={processing} /></label>
        {mode === "image" && <label className="block space-y-2 text-sm"><span>參考圖片，選填</span><Input type="file" accept="image/png,image/jpeg" disabled={processing} onChange={e => { const f = e.target.files?.[0]; if (f) void fileDataURL(f).then(setReference).catch(e => setError(errorMessage(e))); else setReference(""); }} />{reference && <Image src={reference} alt="生成參考圖片" width={128} height={128} unoptimized className="max-h-32 w-auto rounded-lg" />}</label>}
        <div className="grid grid-cols-2 gap-4">{mode === "image" ? <label className="space-y-2 text-sm"><span>尺寸</span><NativeSelect value={size} onChange={e => setSize(Number(e.target.value))}>{[256, 384, 512].map(n => <NativeSelectOption key={n} value={n}>{n} × {n}</NativeSelectOption>)}</NativeSelect></label> : <label className="space-y-2 text-sm"><span>長度，秒</span><Input type="number" min={0.5} max={30} step={0.5} value={duration} onChange={e => setDuration(Number(e.target.value))} /></label>}<label className="space-y-2 text-sm"><span>種子，選填</span><Input type="number" min={0} max={2147483647} step={1} placeholder="隨機" value={seed} onChange={e => setSeed(e.target.value)} /></label></div>
      </>}
      {error && <p role="alert" className="text-sm">{error}</p>}
      <Button type="submit" disabled={!model.ready || processing || (isInput ? !file : !prompt.trim())} className="w-full">{!model.ready ? "等待模型就緒" : processing ? <><LoaderCircle className="motion-safe:animate-spin" />處理中</> : isInput ? "開始處理" : "開始生成"}</Button>
      {job?.state === "running" && <Button type="button" variant="ghost" className="w-full" onClick={() => void api(`jobs/${job.job_id}`, { method: "DELETE" }).then(onRefresh).catch(e => setError(errorMessage(e)))}>取消，等待目前運算結束</Button>}
    </form>
    <div className="flex min-h-80 flex-col items-center justify-center gap-4 rounded-xl border p-5" aria-live="polite">
      {!job && <p className="text-sm text-muted-foreground">你的結果會出現在這裡。</p>}
      {job?.state === "running" && <><LoaderCircle className="size-6 animate-spin" /><p className="text-sm text-muted-foreground">模型正在處理，完成後會自動顯示。</p></>}
      {job?.state === "error" && <p role="alert" className="break-words text-sm">{job.detail}</p>}
      {outputURL && <>{mode === "image" ? <Image src={outputURL} width={512} height={512} alt={prompt || "生成的圖片"} unoptimized className="h-auto w-full rounded-lg" /> : <audio src={outputURL} controls className="w-full" />}<a href={outputURL} download className="inline-flex items-center gap-2 text-sm underline"><Download className="size-4" />下載{mode === "image" ? "圖片" : "音訊"}</a><p className="text-xs text-muted-foreground">檔案保留 24 小時{typeof result?.seed === "number" ? `，種子 ${result.seed}` : ""}</p></>}
      {transcript && <><pre className="max-h-[50svh] w-full overflow-y-auto whitespace-pre-wrap break-words font-sans text-sm">{transcript}</pre><Button variant="outline" onClick={() => void navigator.clipboard.writeText(transcript).catch(e => setError(errorMessage(e)))}>複製結果</Button></>}
      {result && typeof result.license === "string" && <p className="text-xs text-muted-foreground">授權：{result.license}</p>}
    </div>
  </div>;
}
