import { client, fixture } from "./setup.mjs";
import assert from "node:assert/strict";
const f = fixture(),
  c = await client(f, process.argv[3]);
try {
  const call = async (name, args) => {
    const r = await c.callTool(
      { name: "rw_" + name, arguments: args },
      undefined,
      { timeout: 80000 },
    );
    assert.ok(!r.isError, JSON.stringify(r.content));
    return r.structuredContent.value;
  };
  const v = await call("pr", {
    url: process.argv[2] || "https://github.com/octocat/Hello-World/pull/11903",
    save: false,
  });
  console.log(v.pr.title, v.files.length, "登录", v.pr.auth);
  const diff = await call("diff", {
    session: v.session,
    file: v.files.find((f) => !f.binary).id,
  });
  console.log("Diff", diff.total);
  const entry = await c.callTool({
    name: "open_review_workbench",
    arguments: {},
  });
  const args = { key: entry.structuredContent.key, session: v.session };
  const chat = await call("chat_state", args);
  assert.equal(chat.route.folder, "");
  assert.equal(chat.route.project, "");
  assert.deepEqual(chat.turns, []);
  const prompt = await call("chat_context", {
    ...args,
    question: "检查范围",
    review: true,
    checks: [],
  });
  assert.ok(
    prompt.includes(v.pr.sha) &&
      prompt.includes("检查范围") &&
      prompt.includes(v.files[0].path),
  );
  console.log(
    "PR 会话上下文已生成，未发送",
    prompt.length,
    "字符",
    "测试进程 CLI",
    chat.cli,
    "桌面",
    chat.desktop,
  );
  assert.ok(diff.total > 0);
  const activity = await call("activity", { session: v.session });
  console.log(
    "CI",
    activity.checks.length,
    "评论",
    activity.comments.length,
    activity.warnings,
  );
} finally {
  await c.close();
}
