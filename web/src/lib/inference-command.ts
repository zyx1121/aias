import type { Deployment } from "./api";

type Shell = "posix" | "powershell";
const quote = (value: string, shell: Shell) => `'${value.replaceAll("'", shell === "powershell" ? "''" : "'\\''")}'`;

export function inferenceCommand(model: Pick<Deployment, "alias" | "capabilities">, endpoint: string, key: string, shell: Shell = "posix") {
  const has = (capability: string) => model.capabilities.includes(capability);
  const args = [shell === "powershell" ? "curl.exe" : "curl", "--fail-with-body", "--silent", "--show-error"];
  const headers = ["-H", quote(`Authorization: Bearer ${key}`, shell)];
  let route: string;
  let body: Record<string, unknown> | undefined;
  if (has("chat")) {
    route = "/chat/completions";
    args.push("--no-buffer");
    body = { model: model.alias, messages: [{ role: "user", content: "Say hello in one sentence." }], max_tokens: 128, stream: true };
  } else if (has("text-to-image")) {
    route = "/images/generations";
    body = { model: model.alias, prompt: "A small ceramic teapot on a wooden table", size: "512x512", steps: 4 };
    args.push("--output", "image-response.json");
  } else if (has("music") || has("sound-effects")) {
    route = "/audio/generations";
    body = { model: model.alias, prompt: has("music") ? "Gentle piano melody" : "Ocean waves on a pebble beach", duration_s: 5 };
  } else if (has("transcription") || has("diarization")) {
    route = "/audio/transcriptions";
    args.push("-F", quote(`model=${model.alias}`, shell), "-F", quote("file=@audio.wav", shell));
    if (has("diarization")) args.push("-F", quote("operation=diarization", shell));
  } else {
    route = "/models";
  }
  args.push(quote(endpoint.replace(/\/$/, "") + route, shell), ...headers);
  if (body) {
    args.push("-H", quote("Content-Type: application/json", shell));
    if (shell === "powershell") {
      // Pipe JSON to native curl to preserve quotes on Windows PowerShell 5.1.
      args.push("--data-binary", quote("@-", shell));
      return `@'\n${JSON.stringify(body)}\n'@ | ${args.join(" ")}`;
    }
    args.push("--data-raw", quote(JSON.stringify(body), shell));
  }
  return (has("transcription") || has("diarization") ? "# 將 audio.wav 換成你的音訊檔案路徑\n" : "") + args.join(" ");
}
