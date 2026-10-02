import test from "node:test";
import assert from "node:assert/strict";
import { AppSessions, cookieValue, routeHost, sameOrigin } from "./security.js";

test("application tickets are single-use, bound to an app, and expire", () => {
  let now = 100000;
  const sessions = new AppSessions(Buffer.alloc(32, 7), () => now);
  const ticket = sessions.issue("magicprompt");
  assert.equal(sessions.redeem(ticket, "anime-background"), undefined);
  const cookie = sessions.redeem(ticket, "magicprompt")!;
  assert.ok(sessions.valid(cookie, "magicprompt"));
  assert.equal(sessions.valid(cookie, "anime-background"), false);
  assert.equal(sessions.redeem(ticket, "magicprompt"), undefined);
  assert.equal(sessions.valid(cookie + "0", "magicprompt"), false);
  const expired = sessions.issue("magicprompt"); now += 30001;
  assert.equal(sessions.redeem(expired, "magicprompt"), undefined);
  now += 12 * 3600000;
  assert.equal(sessions.valid(cookie, "magicprompt"), false);
});
test("host and origin routing cannot promote a model or foreign host to management", () => {
  assert.equal(routeHost("nvidia.aias.zyx.tw", "nvidia.aias.zyx.tw").kind, "store");
  assert.deepEqual(routeHost("app-magicprompt.nvidia.aias.zyx.tw", "nvidia.aias.zyx.tw"), {kind: "app", id: "magicprompt"});
  for (const host of ["nvidia.aias.zyx.tw.evil.test", "a.b.nvidia.aias.zyx.tw", "evil.test", "evil@127.0.0.1"]) assert.equal(routeHost(host, "nvidia.aias.zyx.tw").kind, "invalid");
  assert.equal(routeHost("qwen3.nvidia.aias.zyx.tw", "nvidia.aias.zyx.tw").kind, "model");
  assert.equal(sameOrigin("https://app-magicprompt.nvidia.aias.zyx.tw", "nvidia.aias.zyx.tw"), false);
  assert.equal(sameOrigin("http://127.0.0.1:1234", "127.0.0.1:11402"), false);
  assert.equal(sameOrigin("null", "nvidia.aias.zyx.tw"), false);
  assert.equal(cookieValue("x=one; aias-app-magicprompt=abc; y=two", "aias-app-magicprompt"), "abc");
});
