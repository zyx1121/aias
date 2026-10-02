"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, LoaderCircle, Play, Search, X } from "lucide-react";
import { CatalogScan } from "@/components/catalog-scan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { availabilityLabels, hubCandidates, hubCompatibility, orderHubModels, orderRecipes } from "@/lib/catalog-order";
import { api, post, capabilityLabels, errorMessage, mib, phaseLabels, type HubModel, type Recipe, type Status } from "@/lib/api";

const categories = [
  { id: "all", label: "全部", capabilities: [] },
  { id: "chat", label: "聊天", capabilities: ["chat"] },
  { id: "image", label: "圖片", capabilities: ["text-to-image", "image-to-image"] },
  { id: "audio", label: "音訊", capabilities: ["transcription", "diarization", "music", "sound-effects"] },
] as const;
type Category = typeof categories[number]["id"];
type Props = { recipes: Recipe[]; status: Status | null; busy: boolean; active: boolean; onPreview: (recipe: Recipe) => void; onUse: (id: string) => void };

export function CatalogBrowser({ recipes, status, busy, active, onPreview, onUse }: Props) {
  const [category, setCategory] = useState<Category>("all");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("runtime");
  const [visibleCount, setVisibleCount] = useState(24);
  const recipeSentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active || !recipeSentinel.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisibleCount(count => count + 24);
    }, { rootMargin: "160px" });
    observer.observe(recipeSentinel.current);
    return () => observer.disconnect();
  }, [active, visibleCount, recipes.length, category, query]);
  const selected = categories.find(c => c.id === category)!;
  const available = orderRecipes(recipes.filter(recipe =>
    (category === "all" || selected.capabilities.some(cap => recipe.capabilities.includes(cap))) &&
    `${recipe.title} ${recipe.hf_repo}`.toLowerCase().includes(query.toLowerCase()),
  ), status);

  return <section className="space-y-8" aria-label="模型商店">
    <div className="space-y-4">
      <form className="flex gap-2" role="search" onSubmit={event => { event.preventDefault(); setQuery(draft.trim()); setVisibleCount(24); }}>
        <Input aria-label="搜尋 Hugging Face 模型" placeholder="搜尋 Hugging Face 模型" maxLength={status?.gpu?.backend === "openvino" ? 151 : 160} value={draft} onChange={event => setDraft(event.target.value)} />
        <Button type="submit" variant="outline" aria-label="搜尋"><Search /></Button>
        {(query || draft) && <Button type="button" variant="ghost" aria-label="清除搜尋" onClick={() => { setDraft(""); setQuery(""); setVisibleCount(24); }}><X /></Button>}
      </form>
      <div role="group" aria-label="模型分類" className="flex flex-wrap gap-2">
        {categories.map(item => <Button key={item.id} variant={category === item.id ? "secondary" : "ghost"} aria-pressed={category === item.id} onClick={() => { setCategory(item.id); setVisibleCount(24); }}>{item.label}</Button>)}
      </div>
      <div role="group" aria-label="Hugging Face 範圍" className="flex flex-wrap gap-2">
        <Button size="sm" variant={scope === "runtime" ? "secondary" : "ghost"} aria-pressed={scope === "runtime"} onClick={() => setScope("runtime")}>可檢查配方</Button>
        <Button size="sm" variant={scope === "all" ? "secondary" : "ghost"} aria-pressed={scope === "all"} onClick={() => setScope("all")}>全部 Hugging Face</Button>
      </div>
    </div>
    <CatalogScan active={active} status={status} />
    {available.length > 0 && <section className="space-y-4" aria-label="可安裝模型">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-sm font-medium">安裝配方 · {available.length}</h2><span className="text-xs text-muted-foreground">已啟動與資源足夠的模型優先</span></div>
      <div className="grid gap-4 md:grid-cols-2">{available.slice(0, visibleCount).map(recipe => {
        const deployment = status?.deployments.find(d => d.recipe_id === recipe.id);
        return <Card key={recipe.id}><CardContent className="flex h-full flex-col gap-4 pt-5">
          <div className="flex items-start justify-between gap-4"><div className="min-w-0"><h3 className="break-words text-sm font-medium">{recipe.title}</h3><a className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" href={`https://huggingface.co/${recipe.hf_repo}`} target="_blank" rel="noreferrer">{recipe.hf_repo.split('/')[0]}<ArrowUpRight className="size-3" /></a></div><div className="flex shrink-0 flex-col items-end gap-1">{deployment && <Badge variant="outline">{phaseLabels[deployment.phase]}</Badge>}<Badge variant="outline">{recipe.maturity === "verified" ? "實機已驗證" : recipe.maturity === "compatible" ? "配方已檢查" : "實驗性"}</Badge></div></div>
          <div className="flex flex-wrap gap-2">{recipe.capabilities.map(cap => <Badge variant="secondary" key={cap}>{capabilityLabels[cap] || cap}</Badge>)}{!deployment?.ready && status?.availability?.[recipe.id] && <Badge variant="outline">{availabilityLabels[status.availability[recipe.id]]}</Badge>}</div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t pt-4"><span className="text-xs text-muted-foreground">預估 {recipe.engine === "openvino" ? "記憶體" : "VRAM"} {mib(recipe.engine === "openvino" ? recipe.ram_mib : recipe.vram_mib)}</span><Button size="sm" variant={deployment?.ready ? "outline" : "default"} disabled={busy || (!!deployment && ["installing", "starting", "stopping"].includes(deployment.phase))} onClick={() => deployment?.ready ? onUse(recipe.id) : onPreview(recipe)}>{deployment?.ready ? <><Play />使用</> : deployment?.installed ? <><Play />啟動</> : <><Download />安裝</>}</Button></div>
        </CardContent></Card>;
      })}</div>
      {visibleCount < available.length && <div ref={recipeSentinel} className="flex justify-center py-4"><Button variant="ghost" onClick={() => setVisibleCount(count => count + 24)}>更多安裝配方（{Math.min(visibleCount, available.length)} / {available.length}）</Button></div>}
    </section>}
    <HubResults key={`${category}:${query}:${scope}:${status?.gpu?.backend}`} category={category} query={query} scope={scope} recipes={recipes} status={status} active={active} onPreview={onPreview} />
  </section>;
}

function HubResults({ category, query, scope, recipes, status, active, onPreview }: { category: Category; query: string; scope: string; recipes: Recipe[]; status: Status | null; active: boolean; onPreview: Props["onPreview"] }) {
  const [models, setModels] = useState<HubModel[]>([]);
  const [resolving, setResolving] = useState("");
  const [compatibilityErrors, setCompatibilityErrors] = useState<Record<string, string>>({});
  const [resolvedRecipes, setResolvedRecipes] = useState<Recipe[]>([]);
  const [next, setNext] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sentinel = useRef<HTMLDivElement>(null);
  const cursor = useRef("");
  const controller = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const emptyPages = useRef(0);
  const alive = useRef(false);
  const intel = status?.gpu?.backend === "openvino";
  const allRecipes = [...recipes, ...resolvedRecipes];
  const visibleModels = scope === "runtime" ? hubCandidates(models, allRecipes, intel) : models;

  async function resolve(model: HubModel) {
    setResolving(model.id); setCompatibilityErrors(previous => ({ ...previous, [model.id]: "" }));
    try {
      const { recipe } = await post<{ recipe: Recipe }>("hub/resolve", { repo_id: model.id });
      if (alive.current) { setResolvedRecipes(previous => [...previous.filter(r => r.id !== recipe.id), recipe]); onPreview(recipe); }
    } catch (e) { if (alive.current) setCompatibilityErrors(previous => ({ ...previous, [model.id]: errorMessage(e) })); }
    finally { if (alive.current) setResolving(""); }
  }

  const loadPage = useCallback(async () => {
    if (inFlight.current || !alive.current) return;
    inFlight.current = true;
    const request = new AbortController();
    controller.current = request;
    setLoading(true); setError("");
    try {
      // Older native servers ignore scope. A publisher search keeps those nodes useful too.
      const search = intel && scope === "runtime" && !query.startsWith("OpenVINO/") ? `OpenVINO/${query}` : query;
      const params = new URLSearchParams({ q: search, category: intel && scope === "runtime" ? "all" : category, scope, cursor: cursor.current });
      if (intel && scope === "runtime" && (category === "image" || category === "audio")) { setNext(""); return; }
      const page = await api<{ models: HubModel[]; next_cursor: string }>(`hub?${params}`, { signal: request.signal });
      if (!alive.current || controller.current !== request) return;
      const hasCandidates = scope === "all" || page.models.some(model => model.recipe_ids?.length || hubCompatibility(model, intel).checkable);
      emptyPages.current = hasCandidates ? 0 : emptyPages.current + 1;
      setModels(previous => {
        const merged = new Map(previous.map(model => [model.id, model]));
        page.models.forEach(model => merged.set(model.id, model));
        return [...merged.values()];
      });
      cursor.current = page.next_cursor;
      setNext(page.next_cursor);
    } catch (e) {
      if (!request.signal.aborted && alive.current) setError(errorMessage(e));
    } finally {
      if (controller.current === request && alive.current) { inFlight.current = false; setLoading(false); }
    }
  }, [category, query, scope, intel]);

  useEffect(() => {
    alive.current = true;
    const timer = window.setTimeout(() => void loadPage(), 0);
    return () => { alive.current = false; window.clearTimeout(timer); controller.current?.abort(); inFlight.current = false; };
  }, [loadPage]);

  useEffect(() => {
    if (!active || !next || loading || error || emptyPages.current >= 3 || !sentinel.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadPage();
    }, { rootMargin: "320px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [active, next, loading, error, loadPage]);

  return <section className="space-y-4" aria-label="Hugging Face 模型">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-sm font-medium">Hugging Face</h2><span className="text-xs text-muted-foreground">已載入 {visibleModels.length} 個模型</span></div>
    <p className="text-xs text-muted-foreground">{scope === "runtime" ? "依執行環境尋找配方候選，檢查後確認格式與資源需求。" : "完整瀏覽 Hugging Face，包含需要其他格式、引擎或授權的模型。"}</p>
    <div className="grid gap-4 md:grid-cols-2">{orderHubModels(visibleModels, allRecipes, status).map(model => { const knownRecipe = allRecipes.find(r => r.hf_repo === model.id); const compatibility = hubCompatibility(model, intel); return <Card key={model.id} data-hub-model={model.id}><CardContent className="flex h-full flex-col gap-4 pt-5">
      <a href={model.source_url} target="_blank" rel="noreferrer" className="flex min-w-0 items-start justify-between gap-3 text-sm font-medium"><span className="break-all">{model.id}</span><ArrowUpRight className="size-4 shrink-0" /></a>
      <div className="flex flex-wrap gap-2">{model.pipeline_tag && <Badge variant="secondary" className="max-w-full whitespace-normal break-all">{capabilityLabels[model.pipeline_tag] || model.pipeline_tag}</Badge>}{model.gated && <Badge variant="outline">需接受授權</Badge>}</div>
      {!knownRecipe && <p className="text-xs text-muted-foreground">{compatibilityErrors[model.id] ? "檢查未通過" : model.check?.state === "unsupported" ? "批次檢查未通過" : model.check?.state === "retry" ? "暫時無法檢查，待重試" : compatibility.label}</p>}
      {(compatibilityErrors[model.id] || model.check?.reason) && <p role="alert" className="break-words text-xs text-muted-foreground">{compatibilityErrors[model.id] || model.check?.reason}</p>}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-muted-foreground">{new Intl.NumberFormat("zh-TW", { notation: "compact" }).format(model.downloads || 0)} 次下載</span>{knownRecipe ? <Button size="sm" onClick={() => onPreview(knownRecipe)}>查看安裝計畫</Button> : compatibility.checkable && <Button size="sm" variant="outline" disabled={!!resolving} onClick={() => void resolve(model)}>{resolving === model.id ? <><LoaderCircle className="motion-safe:animate-spin" />檢查中</> : compatibilityErrors[model.id] ? "重新檢查" : "檢查安裝計畫"}</Button>}</div>
    </CardContent></Card>; })}</div>
    <div ref={sentinel} className="flex min-h-20 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground" aria-live="polite">
      {loading ? <span className="flex items-center gap-2"><LoaderCircle className="size-4 motion-safe:animate-spin" />正在載入模型</span> : error ? <><p role="alert">{error}</p><Button variant="outline" onClick={() => void loadPage()}>重試載入</Button></> : next ? <Button variant="ghost" onClick={() => { emptyPages.current = 0; void loadPage(); }}>載入更多</Button> : <p>{visibleModels.length ? "已顯示所有結果" : scope === "runtime" ? "找不到配方候選，可切換「全部 Hugging Face」瀏覽。" : "找不到符合的模型。"}</p>}
    </div>
  </section>;
}
