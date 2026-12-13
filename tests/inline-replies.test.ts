import test from "node:test";
import assert from "node:assert/strict";
import type { Pull } from "../src/types";
import { ReplyTickets } from "../src/inline-replies";

const pr = {
  url: "https://github.com/demo/repo/pull/3",
  sha: "a".repeat(40),
  baseSha: "b".repeat(40),
  viewer: "me",
  auth: true,
} as Pull;
function fixture() {
  const jobs = new ReplyTickets();
  const path = "repos/demo/repo/pulls/3";
  const root: any = {
    id: 55,
    node_id: "node",
    user: { login: "author" },
    body: "original",
    line: 4,
    side: "RIGHT",
    path: "main.ts",
    commit_id: pr.sha,
    pull_request_url: "https://api.github.com/" + path,
  };
  const latest = {
    state: "open",
    head: { sha: pr.sha },
    base: { sha: pr.baseSha },
  };
  const thread = {
    id: "thread",
    isResolved: false,
    isOutdated: false,
    comments: { nodes: [{ id: "node" }] },
  };
  const receipt = {
    id: 56,
    user: { login: "me" },
    body: "reply",
    in_reply_to_id: 55,
  };
  let posts = 0;
  const api = async (
    url: string,
    auth: boolean,
    method = "GET",
    data?: any,
  ) => {
    assert.ok(auth);
    if (method === "GET" && url === path) return latest;
    if (method === "GET" && url === "repos/demo/repo/pulls/comments/55")
      return root;
    if (url === "graphql" && data.query.startsWith("query "))
      return {
        data: {
          repository: {
            pullRequest: {
              headRefOid: pr.sha,
              baseRefOid: pr.baseSha,
              reviewThreads: { nodes: [thread] },
            },
          },
        },
      };
    assert.equal(method, "POST");
    assert.equal(url, path + "/comments/55/replies");
    assert.deepEqual(data, { body: "reply" });
    posts++;
    return receipt;
  };
  return {
    root,
    latest,
    thread,
    receipt,
    posts: () => posts,
    prepare: () => jobs.prepare("s", pr, "55", "reply", api),
    confirm: (ticket: string, p = pr, verify = async () => {}) =>
      jobs.confirm("s", p, ticket, verify, api),
  };
}
test("reply is scoped to top-level root; preview is read-only and ticket is single-use", async () => {
  const f = fixture();
  const x = await f.prepare();
  assert.equal(x.original, "original");
  assert.equal(x.viewer, "me");
  assert.equal(x.sha, pr.sha);
  assert.equal(f.posts(), 0);
  assert.ok(await f.confirm(x.ticket));
  await assert.rejects(f.confirm(x.ticket));
  assert.equal(f.posts(), 1);
});
test("wrong PR, reply-to-reply, closed, outdated, resolved, changed root or revision block submission", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => (f.root.pull_request_url += "1"),
    (f: ReturnType<typeof fixture>) => (f.root.in_reply_to_id = 47),
    (f: ReturnType<typeof fixture>) => (f.root.body = "edited"),
    (f: ReturnType<typeof fixture>) => (f.latest.state = "closed"),
    (f: ReturnType<typeof fixture>) => (f.latest.head.sha = "other"),
    (f: ReturnType<typeof fixture>) => (f.latest.base.sha = "other"),
    (f: ReturnType<typeof fixture>) => (f.thread.isResolved = true),
    (f: ReturnType<typeof fixture>) => (f.thread.isOutdated = true),
  ]) {
    const f = fixture();
    const { ticket } = await f.prepare();
    mutate(f);
    await assert.rejects(f.confirm(ticket));
    assert.equal(f.posts(), 0);
  }
});
test("changed account blocks reply; uncertain receipt does not retry", async () => {
  const f = fixture();
  await assert.rejects(
    f.confirm((await f.prepare()).ticket, { ...pr, viewer: "new" }),
  );
  await assert.rejects(
    f.confirm((await f.prepare()).ticket, pr, async () => {
      throw Error("changed");
    }),
  );
  assert.equal(f.posts(), 0);
  f.receipt.in_reply_to_id = 66;
  const { ticket } = await f.prepare();
  await assert.rejects(f.confirm(ticket), /核对/);
  await assert.rejects(f.confirm(ticket));
  assert.equal(f.posts(), 1);
});
