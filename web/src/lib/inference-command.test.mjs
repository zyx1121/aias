import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("./inference-command.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { inferenceCommand } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function argumentsFor(capabilities) {
  const command = inferenceCommand({ alias: "test-model", capabilities }, "https://test-model.example.test/v1", "test'key");
  // Replace curl with an argument recorder, without a network request.
  const script = `curl() { printf '%s\\0' "$@"; }; ${command}`;
  return execFileSync("bash", ["-c", script], { encoding: "utf8" }).split("\0").filter(Boolean);
}

test("curl arguments preserve credentials and send capability-specific requests", () => {
  for (const [capability, route] of [["chat", "chat/completions"], ["text-to-image", "images/generations"], ["music", "audio/generations"], ["sound-effects", "audio/generations"]]) {
    const args = argumentsFor([capability]);
    assert.ok(args.includes(`https://test-model.example.test/v1/${route}`));
    assert.ok(args.includes("Authorization: Bearer test'key"));
    const body = JSON.parse(args[args.indexOf("--data-raw") + 1]);
    assert.equal(body.model, "test-model");
    assert.ok(body.messages || body.prompt);
  }
});

test("audio uploads use multipart, including standalone diarization", () => {
  for (const capability of ["transcription", "diarization"]) {
    const args = argumentsFor([capability]);
    assert.ok(args.includes("file=@audio.wav"));
    assert.ok(args.includes("model=test-model"));
    assert.equal(args.includes("operation=diarization"), capability === "diarization");
    assert.ok(!args.includes("Content-Type: application/json"));
  }
});

test("PowerShell uses native curl and pipes JSON without native argument quote loss", () => {
  const command = inferenceCommand({ alias: "qwen3", capabilities: ["chat"] }, "https://qwen3.example.test/v1/", "test'key", "powershell");
  assert.ok(command.startsWith("@'\n"));
  assert.equal(JSON.parse(command.split("\n")[1]).model, "qwen3");
  assert.ok(command.includes("'@ | curl.exe"));
  assert.ok(command.includes("--data-binary '@-'"));
  assert.ok(command.includes("Bearer test''key"));
  assert.ok(command.includes("/v1/chat/completions"));
});
