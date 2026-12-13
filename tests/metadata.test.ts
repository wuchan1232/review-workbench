import test from "node:test";
import assert from "node:assert/strict";
import {
  MetadataTickets,
  metadataChange,
  planMetadata,
  labelCatalog,
} from "../src/metadata";
import type { Pull } from "../src/types";
function fixture() {
  const sha = "a".repeat(40);
  const pr = {
    auth: true,
    viewer: "owner",
    author: "author",
    url: "https://github.com/a/b/pull/42",
    sha,
    baseSha: sha,
    base: "main",
    state: "已打开",
    title: "Before",
    body: "Description",
    labels: ["bug"],
  } as Pull;
  const item = {
    node_id: "PR42",
    head: { sha },
    base: { ref: "main", sha },
    state: "open",
    draft: false,
    merged: false,
    title: pr.title,
    body: pr.body,
    labels: [{ name: "bug", node_id: "label1" }],
    requested_reviewers: [],
  };
  const writes: any[] = [];
  const api = async (
    path: string,
    auth: boolean,
    method?: string,
    args?: any,
  ) => {
    assert.ok(auth);
    if (method) {
      assert.equal(path, "graphql");
      assert.equal(method, "POST");
      writes.push(args);
      item.title = args.variables.input.title;
      return { data: { updatePullRequest: { pullRequest: { id: "PR42" } } } };
    }
    if (path === "repos/a/b/labels?per_page=100")
      return [{ name: "feature", node_id: "label2" }];
    if (path === "users/test")
      return { type: "User", login: "test", node_id: "U_test" };
    assert.equal(path, "repos/a/b/pulls/42");
    return item;
  };
  return { api, item, pr, writes, tickets: new MetadataTickets() };
}
test("PR 元数据：只读预览、确认前复查、写入后核实、不可重放", async () => {
  const { api, item, pr, writes, tickets } = fixture();
  const packet = await tickets.prepare(
    "session",
    pr,
    { kind: "title", value: "After" },
    api,
  );
  assert.equal(packet.before, pr.title);
  assert.equal(packet.after, "After");
  assert.equal(writes.length, 0);
  let verified = 0;
  const verify = async () => {
    verified++;
  };
  assert.ok(await tickets.confirm("session", pr, packet.ticket, verify, api));
  assert.equal(verified, 2);
  assert.equal(item.title, "After");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].variables.input, {
    pullRequestId: "PR42",
    title: "After",
  });
  await assert.rejects(
    tickets.confirm("session", pr, packet.ticket, verify, api),
    /失效/,
  );
  assert.equal(writes.length, 1);
});
test("PR 元数据：账号、提交、会话、远端内容变更不可确认", async () => {
  for (const scenario of [
    "login",
    "sha",
    "text",
    "session",
    "accountChanged",
  ]) {
    const { api, item, pr, writes, tickets } = fixture();
    const { ticket } = await tickets.prepare(
      "session",
      pr,
      { kind: "title", value: "New" },
      api,
    );
    if (scenario === "sha") item.head.sha = "b".repeat(40);
    if (scenario === "text") item.title = "Edited remotely";
    if (scenario === "login") pr.viewer = "other";
    await assert.rejects(
      tickets.confirm(
        scenario === "session" ? "other" : "session",
        pr,
        ticket,
        async () => {
          if (scenario === "accountChanged") throw Error("账号已切换");
        },
        api,
      ),
      /刷新|失效|账号已切换/,
    );
    assert.equal(writes.length, 0);
  }
});
test("PR 元数据：只加选中的审查人或标签，不替换现有集合", async () => {
  const { api, pr, writes, item } = fixture();
  assert.deepEqual(await labelCatalog(pr, api), {
    labels: ["feature"],
    partial: false,
  });
  for (const [kind, value, expected] of [
    ["labelAdd", "feature", { labelableId: "PR42", labelIds: ["label2"] }],
    ["labelRemove", "bug", { labelableId: "PR42", labelIds: ["label1"] }],
    [
      "reviewer",
      "test",
      { pullRequestId: "PR42", userIds: ["U_test"], union: true },
    ],
  ] as const) {
    const plan = await planMetadata(
      pr,
      metadataChange.parse({ kind, value }),
      api,
    );
    assert.deepEqual(plan.input, expected);
  }
  assert.equal(
    (await planMetadata(pr, { kind: "draft" }, api)).operation,
    "convertPullRequestToDraft",
  );
  assert.equal(
    (await planMetadata(pr, { kind: "close" }, api)).input.state,
    "CLOSED",
  );
  item.draft = true;
  pr.state = "草稿";
  assert.equal(
    (await planMetadata(pr, { kind: "ready" }, api)).operation,
    "markPullRequestReadyForReview",
  );
  item.state = "closed";
  pr.state = "已关闭";
  assert.equal(
    (await planMetadata(pr, { kind: "reopen" }, api)).input.state,
    "OPEN",
  );
  item.merged = true;
  await assert.rejects(planMetadata(pr, { kind: "reopen" }, api), /刷新/);
  assert.equal(writes.length, 0);
  assert.ok(
    !metadataChange.safeParse({ kind: "reviewer", value: "a/other" }).success,
  );
  assert.ok(
    !metadataChange.safeParse({ kind: "draft", nodeId: "bad" }).success,
  );
});
test("PR 元数据：结果不明只提示核对，不自动重试", async () => {
  const { api, pr, writes, tickets } = fixture();
  const { ticket } = await tickets.prepare(
    "s",
    pr,
    { kind: "title", value: "New" },
    api,
  );
  const broken = async (...args: Parameters<typeof api>) => {
    const result = await api(...args);
    if (args[2]) throw Error("response lost");
    return result;
  };
  await assert.rejects(
    tickets.confirm("s", pr, ticket, async () => {}, broken),
    /不要重复/,
  );
  await assert.rejects(
    tickets.confirm("s", pr, ticket, async () => {}, broken),
    /失效/,
  );
  assert.equal(writes.length, 1);
});
