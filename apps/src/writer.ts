/** The model that writes an application from a person's words. It runs only while making or changing one. */
export type Writer = {kind: "openai" | "anthropic"; url: string; model: string; key: string};
export type Message = {role: "user" | "assistant"; content: string};

export const system = `You write one small web app for a local app store. Return only the content of app.py, no Markdown fence, no explanation.
The first line is a comment with a short name for the app in Traditional Chinese (Taiwan): # title: <name>
Rules: Python 3.12 and Gradio 6. Define \`demo\` as a gr.Blocks. Do not call launch(). There is no network access at run time. Only these packages exist: gradio, pandas, numpy, PIL and the standard library. Write files only under /data or /tmp. Interface text in Traditional Chinese (Taiwan). The store gives every app its look: do not set theme, css, js or head, and use no emoji in titles. Use one gr.Button(variant="primary") for the main action and plain gr components for the rest. Check bad input and show a clear message. Axes of bar charts start at 0.
The store gives the app one AI model. Use it when the task needs to understand or write text: \`from store import ask, stream\`. \`ask(prompt, system="") -> str\` returns the full answer. \`stream(prompt, system="")\` yields the answer so far. Both raise RuntimeError with a message that is ready to show. The model is small and answers at most about 700 words: ask for one clear thing, give the exact output format, and parse the answer defensively.
When the person asks for a change, return the whole new app.py.`;

export function clean(text: string) {
  return text.trim().replace(/^```[a-zA-Z]*\n/, "").replace(/\n```\s*$/, "").trim() + "\n";
}
export function title(source: string) {
  return /^#\s*title:\s*(.{1,40})$/m.exec(source)?.[1]?.trim() || "新應用";
}

export async function write(writer: Writer, messages: Message[], signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(240_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  if (writer.kind === "anthropic") {
    response = await fetch(writer.url, {method: "POST", signal: combined, headers: {"content-type": "application/json", "x-api-key": writer.key, "anthropic-version": "2023-06-01"}, body: JSON.stringify({model: writer.model, max_tokens: 16000, system, messages})});
  } else {
    response = await fetch(writer.url, {method: "POST", signal: combined, headers: {"content-type": "application/json", authorization: `Bearer ${writer.key}`}, body: JSON.stringify({model: writer.model, max_tokens: 12000, messages: [{role: "system", content: system}, ...messages], chat_template_kwargs: {enable_thinking: false}})});
  }
  if (!response.ok) { console.error("Writer model failure:", response.status, (await response.text()).slice(0, 500)); throw new Error("寫程式的模型沒有回應，請再試一次。"); }
  const data = await response.json() as {content?: {type: string; text?: string}[]; choices?: {message?: {content?: string}}[]};
  const text = writer.kind === "anthropic" ? (data.content ?? []).filter(part => part.type === "text").map(part => part.text).join("") : data.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) throw new Error("寫程式的模型沒有寫出程式，請換個說法再試。");
  return clean(text);
}
