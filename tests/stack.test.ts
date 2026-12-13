import assert from "node:assert/strict";
import test from "node:test";
import { pullStack } from "../src/stack";
import type { Pull } from "../src/types";

const repo = "owner/project";
const before = "a".repeat(40),
  now = "b".repeat(40);
const ref = (name: string, sha: string, full_name = repo) => ({
  ref: name,
  sha,
  repo: { full_name, default_branch: "main" },
});
const pr = {
  url: "https://github.com/owner/project/pull/2",
  head: "feat/part2",
  base: "feat/part1",
  sha: now,
  baseSha: before,
  auth: true,
} as Pull;
const row = (num: number, base: any, head: any, url?: string) => ({
  html_url: url || "https://github.com/owner/project/pull/" + num,
  title: "PR " + num,
  state: "open",
  base,
  head,
});
const current = row(2, ref(pr.base, before), ref(pr.head, now));
test("only verified same-repository open parent and child references become stack links", async () => {
  const paths: string[] = [];
  const r = await pullStack(pr, async (path, auth) => {
    assert.equal(auth, true);
    paths.push(path);
    if (path.endsWith("/2")) return current;
    const q = new URLSearchParams(path.split("?")[1]);
    if (q.has("head")) {
      assert.equal(q.get("head"), "owner:feat/part1");
      return [
        row(1, ref("main", "x"), ref(pr.base, before)),
        row(7, ref("main", "x"), ref(pr.base, before, "fork/project")),
        row(9, ref("main", "x"), ref(pr.base, now)),
        row(
          4,
          ref("main", "x"),
          ref(pr.base, before),
          "https://other.invalid/owner/project/pull/4",
        ),
      ];
    }
    assert.equal(q.get("base"), "feat/part2");
    return [
      row(3, ref(pr.head, now), ref("feat/next", "c")),
      current,
      row(8, ref(pr.head, before), ref("feat/stale", "c")),
    ];
  });
  assert.equal(paths.length, 3);
  assert.deepEqual(
    r.members.map((x) => [x.title, x.relation]),
    [
      ["PR 1", "base"],
      ["PR 3", "dependent"],
    ],
  );
  assert.equal(r.partial, false);
});
test("stale snapshots must not show a stack, and incomplete reads don't claim completeness", async () => {
  let calls = 0;
  const stale = await pullStack(pr, async () => {
    calls++;
    return row(2, ref(pr.base, before), ref(pr.head, before));
  });
  assert.equal(calls, 1);
  assert.deepEqual(stale, { members: [], partial: true });
  const incomplete = await pullStack(pr, async (path) => {
    if (path.endsWith("/2")) return current;
    if (path.includes("head=")) throw Error("unavailable");
    return [row(3, ref(pr.head, now), ref("feat/next", "c"))];
  });
  assert.equal(incomplete.members.length, 1);
  assert.equal(incomplete.partial, true);
});
