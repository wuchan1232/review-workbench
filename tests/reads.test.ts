import test from "node:test";
import assert from "node:assert/strict";
import { PullReads } from "../src/reads";
import { pullFiles, summary } from "../src/github";
import type { Pull } from "../src/types";

const url = "https://github.com/project/demo/pull/22";
const pr = {
  url,
  auth: true,
  sha: "a".repeat(40),
  baseSha: "b".repeat(40),
  total: 1,
  head: "test",
  base: "main",
} as Pull;
function fixture() {
  let now = 1,
    login = "amy";
  const hits = { metadata: 0, activity: 0, files: 0 };
  const reads = new PullReads({
    now: () => now,
    identity: async () => ({ login, state: "connected", users: [login] }),
    metadata: async (url) => {
      hits.metadata++;
      return { ...pr, url };
    },
    activity: async () => {
      hits.activity++;
      return { comments: [], checks: [], warnings: [] };
    },
    pullFiles: async (p, api, verify) => {
      hits.files++;
      return pullFiles(
        p,
        async (path) =>
          path.includes("files")
            ? []
            : { head: { sha: p.sha }, base: { sha: p.baseSha } },
        verify,
      );
    },
  });
  reads.observe(login);
  return {
    reads,
    hits,
    tick: () => (now += 31000),
    switchTo: (user: string) => {
      login = user;
      reads.observe(login);
    },
  };
}
test("同时点击只读取一次，短期复用文件与活动，手动刷新和超时重新读取", async () => {
  const { reads, hits, tick } = fixture();
  const [a, b] = await Promise.all([reads.open(url), reads.open(url)]);
  assert.equal(a.session, b.session);
  for (const entry of [a, b, await reads.open(url, a.session)]) {
    await Promise.all([
      reads.activity(entry.session),
      reads.files(entry.session),
    ]);
  }
  assert.deepEqual(hits, { metadata: 1, activity: 1, files: 1 });
  tick();
  assert.notEqual((await reads.open(url, a.session)).session, a.session);
  await reads.open(url);
  assert.equal(hits.metadata, 3);
});
test("缓存不能跨账号、跨 PR 复用，切换期间的响应作废", async () => {
  const { reads, switchTo } = fixture();
  const a = await reads.open(url);
  const b = await reads.open(url + "3", a.session);
  assert.notEqual(a.session, b.session);
  const loading = reads.files(a.session);
  switchTo("bob");
  await assert.rejects(loading, /变化/);
  assert.equal(reads.has(a.session), false);
  const c = await reads.open(url, a.session);
  assert.equal(c.pr.viewer, "bob");
  assert.notEqual(c.session, a.session);
});
test("PR 列表预览只使用真实字段，不截断 Markdown", () => {
  const sample = {
    html_url: url,
    title: "中文",
    body: "预览",
    state: "open",
    user: { login: "amy" },
  };
  assert.equal(summary(sample, true).preview?.body, "预览");
  assert.equal(
    summary({ ...sample, body: "#".repeat(5000) }, true).preview?.body,
    undefined,
  );
  assert.equal(summary(sample).preview, undefined);
});
test("变更文件分页并行读取、顺序合并，读取后检查版本", async () => {
  let concurrent = 0,
    max = 0;
  let moved = false;
  async function source(path: string) {
    if (!path.includes("files?"))
      return {
        head: { sha: moved ? "c".repeat(40) : pr.sha },
        base: { sha: pr.baseSha },
      };
    const page = Number(path.split("page=").at(-1));
    max = Math.max(max, ++concurrent);
    await new Promise((resolve) => setTimeout(resolve, 4 - page));
    concurrent--;
    return Array.from({ length: page === 3 ? 1 : 100 }, (_, i) => ({
      filename: page + "-" + i,
      status: "added",
      patch: "+new",
      additions: 1,
      deletions: 0,
    }));
  }
  const all = await pullFiles({ ...pr, total: 201 }, source);
  assert.equal(all.files.length, 201);
  assert.equal(all.files[0].path, "1-0");
  assert.equal(all.files[200].path, "3-0");
  assert.equal(max, 3);
  moved = true;
  await assert.rejects(pullFiles({ ...pr, total: 201 }, source), /已更新/);
});
