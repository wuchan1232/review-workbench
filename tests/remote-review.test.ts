import test from "node:test";
import assert from "node:assert/strict";
import {
  reviewThreads,
  remoteRows,
  threadLocation,
} from "../src/remote-review";
import type { Pull } from "../src/types";
import { parseDiff } from "../src/diff";

const pr = { sha: "a".repeat(40), baseSha: "b".repeat(40), auth: true } as Pull;
const root = {
  id: 42,
  node_id: "R42",
  path: "f.ts",
  commit_id: pr.sha,
  original_commit_id: "c".repeat(40),
  line: 3,
  side: "RIGHT",
  body: "question",
};
const lines = parseDiff("@@ -3,2 +3,2 @@\n-old\n+new\n context");
const load = (data: any[], api = async (): Promise<any> => null) =>
  reviewThreads(data, pr, "demo/repo", "2", api);

test("review thread groups replies even when received first, and keeps resolved state", async () => {
  const replies = [{ id: 43, in_reply_to_id: 42, body: "answer" }, root];
  const items = await load(replies, async () => ({
    data: {
      repository: {
        pullRequest: {
          headRefOid: pr.sha,
          baseRefOid: pr.baseSha,
          reviewThreads: {
            nodes: [
              {
                id: "T1",
                isResolved: true,
                isOutdated: false,
                comments: { nodes: [{ id: "R42" }] },
              },
            ],
          },
        },
      },
    },
  }));
  assert.equal(items.length, 1);
  assert.equal(items[0].replies?.[0].body, "answer");
  assert.equal(items[0].anchor?.threadId, "T1");
  assert.equal(items[0].anchor?.resolved, true);
  assert.equal(threadLocation(items[0]), "f.ts · 新行 3");
  assert.deepEqual(
    remoteRows(items, "f.ts", pr.sha, lines).get(lines[2]),
    items,
  );
});

test("outdated, missing line, orphan, wrong revision, file-level and invalid side cannot anchor", async () => {
  const variants = [
    { line: null, original_line: 3 },
    { position: null },
    { commit_id: "old" },
    { in_reply_to_id: 99 },
    { subject_type: "file" },
    { side: undefined },
    { side: "OTHER" },
    { line: 0 },
    { path: "other.ts" },
  ];
  const items = await load(
    variants.map((v, i) => ({ ...root, id: i + 1, ...v })),
  );
  assert.equal(items[0].anchor?.status, "outdated");
  assert.equal(items[0].line, undefined);
  assert.equal(items[0].anchor?.originalLine, 3);
  assert.equal(remoteRows(items, "f.ts", pr.sha, lines).size, 0);
  assert.equal(remoteRows(await load([root]), "f.ts", "new", lines).size, 0);
  const race = await load([root], async () => ({
    data: {
      repository: {
        pullRequest: { headRefOid: "new", baseRefOid: pr.baseSha },
      },
    },
  }));
  assert.equal(remoteRows(race, "f.ts", pr.sha, lines).size, 0);
});

test("left and right sides, context lines and separate threads keep exact locations", async () => {
  const items = await load(
    [
      root,
      { ...root, id: 44, side: "LEFT" },
      { ...root, id: 45, side: "LEFT", line: 4 },
      { ...root, id: 46 },
    ],
    async () => {
      throw Error("GraphQL unavailable");
    },
  );
  const rows = remoteRows(items, "f.ts", pr.sha, lines);
  assert.equal(items[0].anchor?.resolved, undefined);
  assert.deepEqual(rows.get(lines[1]), [items[1]]);
  assert.deepEqual(rows.get(lines[2]), [items[0], items[3]]);
  assert.deepEqual(rows.get(lines[3]), [items[2]]);
});
