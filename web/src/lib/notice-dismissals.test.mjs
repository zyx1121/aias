import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = ts.transpile(readFileSync(new URL("./notice-dismissals.ts", import.meta.url), "utf8"), {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext});
const { createNoticeDismissals, noticeStorageKey } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const storage = () => {
  const values = new Map();
  return {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
};

test("dismissed model and app notices survive reload while a new launch remains visible", () => {
  const disk = storage();
  const firstPage = createNoticeDismissals(() => disk);
  firstPage.dismiss("job-1");
  firstPage.dismiss("app:magicprompt:100");
  const reloadedPage = createNoticeDismissals(() => disk);
  const dismissed = reloadedPage.getSnapshot();
  assert.deepEqual([...dismissed], ["job-1", "app:magicprompt:100"]);
  assert.equal(dismissed.has("job-2"), false);
  assert.equal(dismissed.has("app:magicprompt:200"), false);
  assert.strictEqual(reloadedPage.getSnapshot(), dismissed);
});

test("tabs merge saved dismissals and changes notify mounted banners", () => {
  const disk = storage();
  const first = createNoticeDismissals(() => disk);
  const second = createNoticeDismissals(() => disk);
  let updates = 0;
  const unsubscribe = second.subscribe(() => { updates++; });
  second.getSnapshot();
  first.dismiss("model-notice");
  second.refresh();
  assert.equal(second.getSnapshot().has("model-notice"), true);
  second.dismiss("app-notice");
  assert.deepEqual([...first.getSnapshot()], ["model-notice", "app-notice"]);
  assert.equal(updates, 2);
  unsubscribe();
  second.refresh();
  assert.equal(updates, 2);
});

test("invalid preferences recover and expired records are cleaned without clearing current dismissals", () => {
  const disk = storage();
  disk.setItem(noticeStorageKey, "{broken");
  let time = 1000;
  const page = createNoticeDismissals(() => disk, () => time);
  assert.equal(page.getSnapshot().size, 0);
  page.dismiss("old");
  time += 24 * 60 * 60 * 1000 + 1;
  page.dismiss("current");
  assert.deepEqual([...createNoticeDismissals(() => disk).getSnapshot()], ["current"]);
});

test("blocked browser storage still dismisses notices for the current page", () => {
  for (const disk of [() => { throw Error("blocked"); }, () => ({getItem: () => null, setItem: () => { throw Error("quota"); }})]) {
    const page = createNoticeDismissals(disk);
    assert.equal(page.getSnapshot().size, 0);
    page.dismiss("model");
    page.dismiss("app");
    assert.deepEqual([...page.getSnapshot()], ["model", "app"]);
  }
});
