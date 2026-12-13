import test from "node:test";
import assert from "node:assert/strict";
import { forViewer, visit, searchInbox, reference } from "../src/inbox";
import type { Summary } from "../src/types";
const pr = (id: number, repo = "demo/studio"): Summary => ({
  url: "https://github.com/" + repo + "/pull/" + id,
  title: "Add CI 检查 " + id,
  time: "2026-01-01T00:00:00Z",
  author: "alice",
  preview: { body: "not in history" },
});
test("PR 直达只接受有效 GitHub 引用；编号匹配完整路径，搜索所有单词、去重", () => {
  assert.equal(reference("demo/studio#3"), pr(3).url);
  assert.equal(
    reference("github.com/demo/studio/pull/3/files?diff=split"),
    pr(3).url,
  );
  for (const text of [
    "#3",
    "/tmp/repo",
    "https://example.org/demo/studio/pull/3",
    "demo/studio#0",
    "demo/studio#3 extra",
  ])
    assert.equal(reference(text), undefined);
  const rows = [pr(3), pr(30), pr(3, "Demo/STUDIO"), pr(3, "demo/docs")];
  assert.deepEqual(searchInbox(" #3 ", rows), [rows[0], rows[3]]);
  assert.deepEqual(searchInbox("studio ALICE 检查 30", rows), [rows[1]]);
  assert.deepEqual(searchInbox("demo/studio#3", rows), [rows[0]]);
  assert.deepEqual(searchInbox("demo/studio#300", rows), []);
});
test("最近按账号隔离，按访问顺序只保留 20 项且不保存 PR 正文", () => {
  let history = visit([], pr(3), "other");
  history = visit(history, pr(4), "");
  for (let i = 1; i <= 25; i++) history = visit(history, pr(i), "me");
  history = visit(history, pr(10, "Demo/STUDIO"), "me");
  const own = forViewer(history, "me");
  assert.equal(own.length, 20);
  assert.equal(own[0].url, pr(10, "Demo/STUDIO").url);
  assert.equal(own[1].url, pr(25).url);
  assert.equal(own.at(-1)?.url, pr(6).url);
  assert.equal(forViewer(history, "other")[0].url, pr(3).url);
  assert.equal(forViewer(history, "")[0].url, pr(4).url);
  assert.ok(!JSON.stringify(history).includes("not in history"));
});
