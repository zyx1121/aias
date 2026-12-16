/** Call a running Gradio app the way a visitor would: one endpoint, real inputs, a finished result. */
import { deflateSync } from "node:zlib";

type Parameter = {component?: string; parameter_has_default?: boolean; parameter_default?: unknown; example_input?: unknown};
type Info = {named_endpoints?: Record<string, {parameters?: Parameter[]}>};
const crcTable = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
  return Buffer.concat([length, body, sum]);
}
/** A 256 by 256 picture: a yellow disc on a blue background. */
export function picture() {
  const size = 256; const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) { const inside = (x - 128) ** 2 + (y - 120) ** 2 < 60 ** 2; row.set(inside ? [240, 200, 40] : [70, 130, 180], 1 + x * 3); }
    rows.push(row);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
/** One second of a 440 Hz tone, 16 kHz mono WAV. */
export function sound() {
  const rate = 16000; const samples = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) samples.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / rate)), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples.length, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}
const isFile = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && ((value as {meta?: {_type?: string}}).meta?._type === "gradio.FileData" || typeof (value as {path?: unknown}).path === "string" && /^https?:/.test(String((value as {path: string}).path)));

export async function exercise(base: string, headers: Record<string, string>, timeout = 300_000) {
  const info = await (await fetch(base + "/gradio_api/info", {headers, signal: AbortSignal.timeout(30000)})).json() as Info;
  const endpoints = Object.entries(info.named_endpoints ?? {}).filter(([path]) => !path.startsWith("/_")).slice(0, 3);
  if (!endpoints.length) throw new Error("no public endpoint");
  const failures: string[] = [];
  for (const [path, endpoint] of endpoints) {
    try {
      // Files in examples point at the internet. Upload a local picture or sound instead.
      async function upload(component: string) {
        const kind = /audio/i.test(component) ? {data: sound(), name: "tone.wav", type: "audio/wav"} : /image|gallery|annotated/i.test(component) ? {data: picture(), name: "picture.png", type: "image/png"} : undefined;
        if (!kind) throw new Error(`${component} input is not synthesized`);
        const form = new FormData(); form.append("files", new Blob([kind.data], {type: kind.type}), kind.name);
        const response = await fetch(base + "/gradio_api/upload", {method: "POST", headers, body: form, signal: AbortSignal.timeout(30000)});
        if (!response.ok) throw new Error(`upload HTTP ${response.status}`);
        const [file] = await response.json() as string[];
        return {path: file, orig_name: kind.name, meta: {_type: "gradio.FileData"}};
      }
      async function fill(value: unknown, component: string): Promise<unknown> {
        if (isFile(value)) return upload(component);
        if (Array.isArray(value)) return Promise.all(value.map(item => fill(item, component)));
        if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await fill(item, component)])));
        return value;
      }
      const data = [];
      for (const parameter of endpoint.parameters ?? []) {
        const component = parameter.component ?? "";
        const fileInput = /image|audio|video|file|gallery|model3d|editor|slider/i.test(component);
        const example = parameter.parameter_has_default && parameter.parameter_default !== null && !fileInput ? parameter.parameter_default : parameter.example_input;
        data.push(fileInput && (example === null || example === undefined || typeof example === "string") ? await upload(component) : await fill(example ?? null, component));
      }
      const call = await fetch(`${base}/gradio_api/call${path}`, {method: "POST", headers: {...headers, "content-type": "application/json"}, body: JSON.stringify({data}), signal: AbortSignal.timeout(30000)});
      if (!call.ok) throw new Error(`call HTTP ${call.status}`);
      const {event_id} = await call.json() as {event_id: string};
      const stream = await (await fetch(`${base}/gradio_api/call${path}/${event_id}`, {headers, signal: AbortSignal.timeout(timeout)})).text();
      const parts = stream.split("\n\n");
      const complete = parts.find(part => part.startsWith("event: complete"));
      if (!complete) throw new Error("did not complete: " + (parts.find(part => part.startsWith("event: error")) ?? stream).slice(0, 300));
      const output = JSON.parse(complete.split("\n").find(line => line.startsWith("data: "))!.slice(6)) as unknown[];
      if (!Array.isArray(output) || !output.some(item => item !== null && item !== "" && !(Array.isArray(item) && !item.length))) throw new Error("empty output");
      return {endpoint: path, outputs: output.length};
    } catch (error) {
      failures.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(failures.join("; "));
}
