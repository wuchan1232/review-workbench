import assert from "node:assert/strict";
import test from "node:test";
import { mergeOptions, publish } from "../src/github";
import type { Pull } from "../src/types";
test("立即合并在确认时重查同一提交的批准及分支保护，阻塞不发 PUT", async () => {
  const sha = "a".repeat(40);
  const pr = {
    auth: true, sha, baseSha: sha, base: "main",
    url: "https://github.com/test/project/pull/42",
  } as Pull;
  const pullRequest = {
    id: "PR_test", headRefOid: sha, baseRefOid: sha,
    reviewDecision: "APPROVED",
  };
  const repository = { mergeCommitAllowed: true, pullRequest };
  let requests = 0;
  const api = async (path: string, _auth: boolean, method?: string) => {
    if (!method) return { state: "open", head: { sha }, base: { ref: "main", sha } };
    assert.equal(path, "graphql");
    requests++;
    return { data: { repository } };
  };
  assert.deepEqual((await mergeOptions(pr, api)).blocking, []);
  pullRequest.reviewDecision = "CHANGES_REQUESTED";
  await assert.rejects(publish(pr, "merge", "", [], api), /要求更改/);
  repository.mergeCommitAllowed = false;
  await assert.rejects(publish(pr, "merge", "", [], api), /不支持/);
  assert.equal(requests, 3);
});

test("自动合并检查权限和版本，不降级为立即合并", async () => {
  const sha = "a".repeat(40),
    pr = {
      auth: true,
      sha,
      baseSha: sha,
      base: "main",
      url: "https://github.com/test/project/pull/42",
    } as Pull;
  const pullRequest = {
    id: "PR_test",
    headRefOid: sha,
    baseRefOid: sha,
    viewerCanEnableAutoMerge: true,
    autoMergeRequest: null as unknown,
  };
  const repository = {
    autoMergeAllowed: true,
    squashMergeAllowed: true,
    pullRequest,
  };
  const writes: any[] = [];
  const api = async (
    path: string,
    _auth: boolean,
    method?: string,
    payload?: any,
  ) => {
    if (!method)
      return { state: "open", head: { sha }, base: { ref: "main", sha } };
    assert.equal(path, "graphql");
    if (payload.query.startsWith("query")) return { data: { repository } };
    writes.push(payload.variables.input);
    return { data: { enablePullRequestAutoMerge: { pullRequest } } };
  };
  assert.deepEqual((await mergeOptions(pr, api)).methods, ["squash"]);
  const enable = () => publish(pr, "auto_squash", "", [], api);
  await enable();
  assert.deepEqual(writes, [
    { pullRequestId: "PR_test", expectedHeadOid: sha, mergeMethod: "SQUASH" },
  ]);
  await assert.rejects(publish(pr, "auto_merge", "", [], api), /不支持/);
  pullRequest.viewerCanEnableAutoMerge = false;
  await assert.rejects(enable(), /不支持/);
  repository.autoMergeAllowed = false;
  await assert.rejects(enable(), /未开启/);
  pullRequest.autoMergeRequest = { mergeMethod: "MERGE" };
  await assert.rejects(enable(), /已启用/);
  pullRequest.headRefOid = "b".repeat(40);
  await assert.rejects(enable(), /已更新/);
  assert.equal(writes.length, 1);
});
