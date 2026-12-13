import test from "node:test";
import assert from "node:assert/strict";
import {
  revisionKey,
  selectReview,
  verifyReviewAnchors,
} from "../src/review-batch";
import { parseDiff } from "../src/diff";
import { publish } from "../src/github";
import type { FileChange, Note, Pull, Progress } from "../src/types";

const pr = {
  url: "https://github.com/org/repo/pull/9",
  auth: true,
  base: "main",
  sha: "a".repeat(40),
  baseSha: "b".repeat(40),
} as Pull;
const file = {
  id: "f",
  stamp: "first",
  path: "README.md",
  stage: "PR",
  binary: false,
} as FileChange;
const v = { pr, files: [file] };
const note: Note = {
  file: file.id,
  stamp: file.stamp,
  path: file.path,
  stage: file.stage,
  side: "RIGHT",
  line: 1,
  code: "new",
  body: "Review addition",
  reviewFor: revisionKey(pr),
};
const deleted: Note = {
  ...note,
  side: "LEFT",
  body: "Review deletion",
  code: "old",
};
const local: Note = {
  ...note,
  line: 2,
  code: "kept",
  body: "private note",
  reviewFor: undefined,
};
const p: Progress = {
  notes: { note, deleted, local, stale: { ...note, stamp: "old" } },
  text: { review: "review body", discussion: "discussion" },
  done: {},
};
const lines = parseDiff("@@ -1,2 +1,2 @@\n-old\n+new\n kept");
test("batch review excludes private, migrated and stale notes, invalidated by either revision", async () => {
  const packet = selectReview(p, v, "COMMENT");
  assert.deepEqual(packet, { body: "review body", notes: [note, deleted] });
  assert.deepEqual(selectReview(p, v, "APPROVE").notes, packet.notes);
  assert.deepEqual(selectReview(p, v, "REQUEST_CHANGES").notes, packet.notes);
  for (const key of ["sha", "baseSha"])
    assert.deepEqual(
      selectReview(p, { ...v, pr: { ...pr, [key]: "e".repeat(40) } }, "COMMENT")
        .notes,
      [],
    );
  assert.deepEqual(selectReview(p, v, "discussion"), {
    body: "discussion",
    notes: [],
  });
  assert.deepEqual(selectReview(p, v, "inline", local), {
    body: "",
    notes: [local],
  });
  assert.deepEqual(selectReview(p, v, "inline").notes, []);
  assert.deepEqual(selectReview(p, v, "merge"), { body: "", notes: [] });
  let reads = 0;
  await verifyReviewAnchors([...packet.notes, local], v.files, async () => {
    reads++;
    return { lines };
  });
  assert.equal(reads, 1);
  for (const mutation of [
    { path: "other" },
    { side: "LEFT" as const },
    { stamp: "x" },
    { line: 42 },
    { code: "changed" },
  ])
    await assert.rejects(
      verifyReviewAnchors([{ ...note, ...mutation }], v.files, async () => ({
        lines,
      })),
      /不匹配/,
    );
});
test("mock GitHub: separate comment posts once to exact side, batch uses one review; stale head and missing receipts fail", async () => {
  const latest = {
    head: { sha: pr.sha },
    base: { sha: pr.baseSha, ref: "main" },
    state: "open",
  };
  const writes: { endpoint: string; body: any }[] = [];
  const api = async (
    endpoint: string,
    _auth: boolean,
    method?: string,
    body?: unknown,
  ) => {
    if (!method) return latest;
    assert.equal(method, "POST");
    writes.push({ endpoint, body });
    return { id: 15 };
  };
  await publish(pr, "inline", "", [deleted], api);
  assert.deepEqual(writes[0], {
    endpoint: "repos/org/repo/pulls/9/comments",
    body: {
      path: file.path,
      line: 1,
      side: "LEFT",
      commit_id: pr.sha,
      body: deleted.body,
    },
  });
  const packet = selectReview(p, v, "COMMENT");
  await publish(pr, "COMMENT", packet.body, packet.notes, api);
  assert.equal(writes[1].endpoint, "repos/org/repo/pulls/9/reviews");
  assert.deepEqual(
    writes[1].body.comments.map((c: any) => c.body),
    [note.body, deleted.body],
  );
  assert.ok(!JSON.stringify(writes).includes("private note"));
  await assert.rejects(publish(pr, "inline", "", [note, local], api), /一条/);
  await assert.rejects(
    publish(pr, "inline", "", [note], async (_p, _a, method) =>
      method ? {} : latest,
    ),
    /无法确认/,
  );
  latest.head.sha = "c".repeat(40);
  await assert.rejects(publish(pr, "inline", "", [note], api), /更新/);
  assert.equal(writes.length, 2);
});
