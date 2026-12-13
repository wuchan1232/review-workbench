import assert from "node:assert/strict";
import test from "node:test";
import { checkDraft, collectChecks, mergeSignals, elapsed, runningStart, conflictDraft } from "../src/checks";
import { mergeOptions } from "../src/github";
import type { Pull } from "../src/types";

const sha = "a".repeat(40);
const pr = {
  url: "https://github.com/test/project/pull/42",
  auth: true,
  sha,
  baseSha: sha,
} as Pull;

test("运行时间只取实际运行检查的开始时间，不拿排队或无效时间推算", () => {
  const started_at = "2026-01-01T00:00:00Z";
  const { checks } = collectChecks(pr, {
    check_runs: [
      { name: "a", status: "in_progress", started_at },
      { name: "b", status: "queued", started_at },
      { name: "c", status: "in_progress", started_at: "bad" },
    ],
  }, { statuses: [] });
  const start = runningStart(checks[0]);
  assert.equal(start, Date.parse(started_at));
  assert.equal(elapsed(start, start - 100), "00:00");
  assert.equal(elapsed(start, start + 3599999), "59:59");
  assert.equal(elapsed(start, start + 3601000), "01:00:01");
  assert.ok(Number.isNaN(runningStart(checks[1])));
  assert.ok(Number.isNaN(runningStart(checks[2])));
});

test("只在冲突明确时生成绑定双方版本的只读草稿", () => {
  assert.throws(() => conflictDraft(pr), /尚未确认/);
  const baseSha = "b".repeat(40);
  const body = conflictDraft({ ...pr, baseSha, hasConflicts: true });
  for (const v of [sha, baseSha, pr.url, "只读", "不要修改"])
    assert.ok(body.includes(v));
});

test("失败项按检查 ID 与 SHA 绑定，不转发第三方带签名链接或过期结果", () => {
  const { checks, checksPartial } = collectChecks(
    pr,
    {
      total_count: 3,
      check_runs: [
        {
          id: 1,
          name: "frontend",
          head_sha: sha,
          conclusion: "failure",
          details_url: "https://unsafe.example?secret=1",
        },
        { id: 2, name: "frontend", head_sha: sha, conclusion: "failure" },
        { id: 3, name: "old", head_sha: "b".repeat(40), conclusion: "failure" },
      ],
    },
    { sha, statuses: [] },
  );
  assert.equal(checksPartial, true);
  assert.equal(checks.length, 2);
  const text = checkDraft(pr, [checks[1]], checksPartial);
  assert.ok(text.includes(sha));
  assert.match(text, /check_run_id=2/);
  assert.doesNotMatch(text, /unsafe|secret|check_run_id=1|old/);
  assert.match(text, /未附日志正文/);
  assert.match(text, /部分检查/);
});

test("CI 检查缺页、失败的读取和旧状态不能报全绿", () => {
  const one = { check_runs: [{ name: "build", conclusion: "success" }] };
  assert.equal(collectChecks(pr, one, { statuses: [] }).checksPartial, false);
  assert.equal(collectChecks(pr, one, null).checksPartial, true);
  assert.equal(
    collectChecks(pr, { ...one, total_count: 15 }, { statuses: [] })
      .checksPartial,
    true,
  );
  assert.equal(
    collectChecks(pr, one, {
      sha: "b".repeat(40),
      statuses: [{ context: "ci", state: "success" }],
    }).checks.length,
    1,
  );
});

test("合并阻塞区分失败的非必需检查、缺页与真实阻塞", async () => {
  const pullRequest = {
    id: "PR_test",
    headRefOid: sha,
    baseRefOid: sha,
    mergeStateStatus: "UNSTABLE",
    mergeable: "MERGEABLE",
    statusCheckRollup: {
      state: "FAILURE",
      contexts: {
        pageInfo: { hasNextPage: true },
        nodes: [{ isRequired: false, conclusion: "FAILURE" }],
      },
    },
  };
  const repository = {
    viewerPermission: "WRITE",
    squashMergeAllowed: true,
    pullRequest,
  };
  const result = await mergeOptions(
    pr,
    async (_path, _auth, _method, data: any) => {
      assert.match(data.query, /isRequired\(pullRequestNumber:/);
      assert.equal(data.variables.number, 42);
      return { data: { repository } };
    },
  );
  assert.deepEqual(result.blocking, []);
  assert.match(result.notices.join(" "), /列表不完整/);
  const conflict = mergeSignals({
    viewerPermission: "READ",
    pullRequest: {
      ...pullRequest,
      mergeable: "CONFLICTING",
      reviewDecision: "REVIEW_REQUIRED",
      statusCheckRollup: {
        contexts: {
          nodes: [
            { isRequired: true, conclusion: "FAILURE" },
            { isRequired: true, state: "PENDING" },
          ],
        },
      },
    },
  });
  const text = conflict.blocking.join(" ");
  for (const hint of ["批准", "冲突", "写权限", "必需检查未通过", "未完成"])
    assert.ok(text.includes(hint));
  assert.match(
    mergeSignals({ pullRequest: { mergeStateStatus: "UNKNOWN" } }).notices.join(
      " ",
    ),
    /尚未确认/,
  );
});
