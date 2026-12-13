import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDiff, splitLines } from "../src/diff";
import { request, publish, pull, activity } from "../src/github";
import { address, sourceKind, parsePR } from "../src/source";
import { discover, local, history, validSha, safePath } from "../src/git";
import { Store } from "../src/state";
import { parseStats } from "../src/git";
import type { Pull, Note } from "../src/types";
// @ts-ignore test harness also runs in plain Node
import { fixture, client } from "./setup.mjs";
test("CRLF、多段补丁、增删行号和并排对齐", () => {
  const rows = parseDiff(
    "--- a/\r\n+++ b/\r\n@@ -3,2 +4,3 @@\r\n shared\r\n-old\r\n+new\r\n+++code\r\n@@ -7 +12 @@\n-end\n+last\n\\ No newline at end of file",
  );
  assert.deepEqual(
    rows.map((r) => r.left || r.right || 0),
    [0, 3, 4, 5, 6, 0, 7, 12, 0],
  );
  assert.equal(rows[4].text, "++code");
  assert.equal(splitLines(rows)[2][1]?.right, 5);
  assert.equal(splitLines(rows)[3][0], undefined);
});
test("NUL 格式统计覆盖重命名、制表符、二进制文件", () => {
  const stats = parseStats(
    ":100644 100644 aaaaaaa bbbbbbb R092\0旧名\0新\t名\0:100644 100644 aaaaaaa ccccccc M\0pic.png\0" +
      "4\t1\t\0旧名\0新\t名\0-\t-\tpic.png\0",
  );
  assert.deepEqual(stats[0], {
    status: "R",
    old: "旧名",
    path: "新\t名",
    plus: 4,
    minus: 1,
    binary: false,
  });
  assert.equal(stats[1].binary, true);
});
test("区分复制的本地路径、PR 地址和普通搜索词", () => {
  const copied = ' "D:\\我的项目\\工作 台" ';
  assert.equal(sourceKind(copied), "folder");
  assert.equal(address(copied), "D:\\我的项目\\工作 台");
  assert.equal(sourceKind("/Users/test/repo"), "folder");
  assert.equal(sourceKind("https://github.com/a/b/pull/1"), "url");
  for (const input of [
    "功能",
    "src/file.ts",
    "D:repo",
    "//host/share",
    "\\\\host\\share",
  ])
    assert.equal(sourceKind(input), "");
});
test("严格 URL、提交和路径校验", async () => {
  assert.equal(
    parsePR("https://github.com/owner/project/pull/17/files#diff").url,
    "https://github.com/owner/project/pull/17",
  );
  for (const s of [
    "https://github.com.evil/owner/r/pull/1",
    "https://user@github.com/a/r/pull/1",
    "https://github.com/a/../pull/1",
    "https://github.com/a/r/pull/2;foo",
    "https://github.com/a/r/pull/0",
    "http://github.com/a/r/pull/1",
    "https://github.com/a/r/pull/1/../../x",
  ])
    assert.throws(() => parsePR(s));
  for (const s of ["--exec", "HEAD;calc", "a".repeat(39)])
    assert.throws(() => validSha(s));
  for (const s of ["../.env", "D:\\Windows", "a/../b", ".git/config", "x\0x"])
    assert.throws(() => safePath(s));
  await assert.rejects(request("repos/a/b", false, "PUT", {}));
});
test("真实仓库、两种暂存状态、首提交、分支、未跟踪及变更识别", async () => {
  const f = fixture();
  assert.equal((await discover([f.parent]))[0].dir, f.dir);
  const w = await local(f.dir, "work");
  assert.deepEqual(
    w.files.map((f) => f.stage),
    ["未暂存", "已暂存", "未跟踪"],
  );
  assert.deepEqual(
    w.files.map((f) => f.plus),
    [3, 2, 1],
  );
  assert.match(JSON.stringify(await w.diff(w.files[0])), /代码审查/);
  assert.match(JSON.stringify(await w.diff(w.files[1])), /工作台/);
  assert.match(JSON.stringify(await w.diff(w.files[2])), /字面量文件/);
  const branch = await local(f.dir, "branch");
  assert.equal(branch.base, "main");
  assert.equal(branch.files[0].minus, 1);
  const logs = await history(f.dir);
  assert.equal(logs.length, 2);
  const root = await local(f.dir, "commit", logs[1].sha);
  assert.equal(root.files[0].plus, 2);
  assert.match(JSON.stringify(await root.diff(root.files[0])), /欢迎/);
  writeFileSync(f.file, "changed");
  await assert.rejects(w.diff(w.files[0]), /刷新/);
});
test("独立视图并发落盘及重新加载", async () => {
  const f = fixture();
  const stores = [new Store(f.data), new Store(f.data)];
  await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      stores[i % 2].change((d) => {
        d.saved.push({ url: String(i), title: "中文", author: "", time: "" });
      }),
    ),
  );
  assert.equal((await new Store(f.data).read()).saved.length, 25);
  writeFileSync(stores[0].file, "broken");
  await assert.rejects(stores[0].change((d) => (d.last = "")));
  assert.equal(readFileSync(stores[0].file, "utf8"), "broken");
});
test("真实 stdio 入口、资源、可见性、写入草稿、重启恢复及越界拦截", async () => {
  const f = fixture();
  let c = await client(f);
  try {
    const tools = (await c.listTools()).tools;
    assert.ok(tools.length > 8);
    const entry = tools.find((t: any) => t.name === "open_review_workbench");
    assert.deepEqual(
      entry._meta["com.google.antigravity/ui"].entrypoints.map(
        (e: any) => e.type,
      ),
      ["global", "aux_pane"],
    );
    for (const t of tools.filter((t: any) => t.name !== entry.name))
      assert.deepEqual(t._meta.ui.visibility, ["app"]);
    assert.ok(c.getServerCapabilities().resources);
    const html = (await c.readResource({ uri: entry._meta.ui.resourceUri }))
      .contents[0];
    assert.equal(html.mimeType, "text/html;profile=mcp-app");
    assert.ok(Buffer.byteLength(html.text) < 2097152);
    const result = await c.callTool({ name: entry.name, arguments: {} });
    assert.ok(!result.isError && JSON.stringify(result).length < 1024);
    assert.ok(
      (
        await c.callTool({
          name: "rw_confirm",
          arguments: {
            ticket: result.structuredContent.key,
            key: result.structuredContent.key,
          },
        })
      ).isError,
    );
    const call = async (name: string, args: any = {}) => {
      const r = await c.callTool({ name: "rw_" + name, arguments: args });
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent.value;
    };
    assert.ok((await call("init")).repos.some((r: any) => r.dir === f.dir));
    const args = { dir: f.dir, mode: "work" };
    const v = await call("local", args);
    const file = v.files[0].id,
      session = v.session;
    const diff = await call("diff", { session, file });
    assert.ok(diff.uri.startsWith("file:///") && !diff.uri.includes(" "));
    await call("save", {
      session,
      change: {
        kind: "note",
        file,
        body: "请修复",
        line: 1,
        side: "RIGHT",
        code: "test",
      },
    });
    await call("save", {
      session,
      change: { kind: "done", file, checked: true },
    });
    assert.ok(
      (
        await c.callTool({
          name: "rw_local",
          arguments: { dir: "C:\\", mode: "work" },
        })
      ).isError,
    );
    assert.ok(
      (
        await c.callTool({
          name: "rw_diff",
          arguments: { session, file: "../secret" },
        })
      ).isError,
    );
    await call("preferences", { visible: ["team", "mine"], compact: true });
    assert.equal((await call("init")).preferences.mergeMethod, "squash");
    await call("preferences", { mergeMethod: "rebase" });
    await call("preferences", { instructions: "优先审查数据库变更" });
    await c.close();
    c = await client(f);
    assert.deepEqual((await call("init")).preferences, {
      visible: ["team", "mine"],
      compact: true,
      mergeMethod: "rebase",
      instructions: "优先审查数据库变更",
    });
    assert.equal((await call("init")).last, f.dir);
    const { progress } = await call("local", args);
    assert.equal((Object.values(progress.notes)[0] as Note).body, "请修复");
    assert.ok(progress.done[file]);
  } finally {
    await c.close();
  }
});
test("PR 读取、CI、Review、三种合并与新提交拦截（模拟 GitHub）", async () => {
  const sha = "a".repeat(40),
    url = "https://github.com/test/project/pull/22";
  const latest = {
    html_url: url,
    head: { sha, ref: "feature" },
    base: { sha, ref: "main" },
    state: "open",
    labels: [],
    changed_files: 1,
    created_at: "2026-01-01T00:00:00Z",
    requested_reviewers: [{ login: "test1" }],
    requested_teams: [{ name: "test2" }],
  };
  const out: any[] = [];
  const mock = async (
    path: string,
    auth: boolean,
    method?: string,
    payload?: any,
  ) => {
    if (path === "graphql" && payload.query.startsWith("query"))
      return {
        data: {
          repository: {
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            pullRequest: { id: "PR22", headRefOid: sha, baseRefOid: sha },
          },
        },
      };
    if (method) {
      out.push({ path, method, payload });
      return { merged: true };
    }
    if (path.includes("/files?"))
      return [
        {
          filename: "f.ts",
          status: "modified",
          patch: "@@ -1 +1 @@\n-old\n+new",
        },
      ];
    if (path.includes("/pulls/22/commits?"))
      return [
        {
          sha,
          commit: {
            message: "标题\n\n正文",
            author: { name: "reviewer", date: "2026-01-02T00:00:00Z" },
          },
        },
      ];
    if (path.includes("check-runs"))
      return { check_runs: [{ name: "typecheck", conclusion: "failure" }] };
    if (path.includes("?")) return [];
    return latest;
  };
  const v = await pull(url, true, mock);
  assert.equal((await v.diff(v.files[0])).lines.length, 3);
  const info = await activity(v.pr, mock);
  assert.equal(info.checks[0].state, "failure");
  assert.deepEqual(v.pr.reviewers, ["test1", "test2"]);
  assert.equal(info.commits?.[0].title, "标题");
  await publish(
    v.pr,
    "COMMENT",
    "建议",
    [{ body: "说明", line: 1, side: "LEFT", path: "f.ts" } as Note],
    mock,
  );
  assert.equal(out[0].payload.comments[0].side, "LEFT");
  assert.equal(out[0].payload.commit_id, sha);
  for (const op of ["merge", "rebase", "squash"] as const) {
    await publish(v.pr, op, "", [], mock);
    assert.deepEqual(out.at(-1).payload, { sha, merge_method: op });
  }
  latest.head.sha = "b".repeat(40);
  await assert.rejects(publish(v.pr, "merge", "", [], mock), /刷新/);
  assert.equal(out.length, 4);
});
