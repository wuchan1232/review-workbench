import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { local } from "../src/git";
import { writeSystemClipboard } from "../src/clipboard";
import {
  fetchCommitFiles,
  fetchFileLines,
  publish,
  resolveThread,
} from "../src/github";
import { verifyReviewAnchors } from "../src/review-batch";
import { parseDiff } from "../src/diff";
import { Chats } from "../src/threads";
import { Store } from "../src/state";
import type { FileChange, Note, Pull, Route } from "../src/types";
// @ts-ignore shared test harness
import { fixture } from "./setup.mjs";

test("本地上下文行展开、忽略空白差异与越界保护", async () => {
  const f = fixture();
  const lines = Array.from({ length: 12 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  await writeFile(f.file, lines.join("\n") + "\n");
  const w = await local(f.dir, "work");
  const target = w.files[0];
  const ctx = await w.readLines(target, 2, 4);
  assert.equal(ctx.totalLines, 12);
  assert.deepEqual(ctx.lines, [
    { line: 2, text: "const line2 = 2;" },
    { line: 3, text: "const line3 = 3;" },
    { line: 4, text: "const line4 = 4;" },
  ]);
  const clamped = await w.readLines(target, -5, 999);
  assert.equal(clamped.totalLines, 12);
  assert.equal(clamped.lines[0].line, 1);
  assert.equal(clamped.lines.at(-1)?.line, 12);

  // Whitespace-only change collapses when ignoreWhitespace is enabled.
  const wsPath = join(f.dir, "src", "ws-only.ts");
  await writeFile(wsPath, "export const wsValue = 1;\n");
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=example@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=NUL",
      "add",
      "src/ws-only.ts",
    ],
    { cwd: f.dir, windowsHide: true },
  );
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=example@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=NUL",
      "commit",
      "-qm",
      "add ws-only file",
    ],
    { cwd: f.dir, windowsHide: true },
  );
  await writeFile(wsPath, "export const wsValue = 1;   \n");
  const normal = await local(f.dir, "work", "", "", false);
  const ws = await local(f.dir, "work", "", "", true);
  assert.ok(normal.files.some((x) => x.path === "src/ws-only.ts"));
  assert.ok(!ws.files.some((x) => x.path === "src/ws-only.ts"));
});

test("多行评论范围、文件源码切片、单提交过滤与讨论解决状态同步（模拟 GitHub）", async () => {
  const sha = "a".repeat(40);
  const baseSha = "b".repeat(40);
  const pr = {
    url: "https://github.com/org/repo/pull/15",
    auth: true,
    viewer: "reviewer",
    author: "dev",
    head: "feat",
    base: "main",
    sha,
    baseSha,
  } as Pull;
  const file = {
    id: "f1",
    stamp: "s1",
    path: "src/a.ts",
    stage: "PR",
    binary: false,
  } as FileChange;
  const diffLines = parseDiff("@@ -1,3 +1,3 @@\n a\n-old\n+new\n c");
  const multiNote: Note = {
    file: file.id,
    stamp: file.stamp,
    path: file.path,
    stage: file.stage,
    side: "RIGHT",
    startSide: "RIGHT",
    startLine: 1,
    line: 3,
    code: "c",
    body: "多行建议",
  };
  await verifyReviewAnchors([multiNote], [file], async () => ({
    lines: diffLines,
  }));
  await assert.rejects(
    verifyReviewAnchors(
      [{ ...multiNote, startLine: 99 }],
      [file],
      async () => ({ lines: diffLines }),
    ),
    /不匹配/,
  );

  const writes: any[] = [];
  const api = async (
    endpoint: string,
    _auth: boolean,
    method?: string,
    payload?: any,
  ) => {
    if (endpoint.startsWith("repos/org/repo/contents/")) {
      const content = Buffer.from("line1\nline2\nline3\nline4\n", "utf8").toString(
        "base64",
      );
      return { encoding: "base64", content };
    }
    if (endpoint === "repos/org/repo/commits/" + sha) {
      return {
        files: [
          { filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-x\n+y" },
        ],
      };
    }
    if (endpoint === "graphql" && method === "POST") {
      writes.push(payload);
      return {
        data: {
          resolveReviewThread: { thread: { id: "T1", isResolved: true } },
        },
      };
    }
    if (method === "POST") {
      writes.push({ endpoint, payload });
      return { id: 101 };
    }
    return {
      head: { sha },
      base: { sha: baseSha, ref: "main" },
      state: "open",
    };
  };

  await publish(pr, "inline", "", [multiNote], api);
  assert.equal(writes[0].payload.start_line, 1);
  assert.equal(writes[0].payload.start_side, "RIGHT");
  assert.equal(writes[0].payload.line, 3);

  const slice = await fetchFileLines(pr, "src/a.ts", 2, 3, api);
  assert.equal(slice.totalLines, 4);
  assert.deepEqual(slice.lines, [
    { line: 2, text: "line2" },
    { line: 3, text: "line3" },
  ]);

  const commitView = await fetchCommitFiles(pr, sha, api);
  assert.equal(commitView.files.length, 1);
  assert.equal((await commitView.diff(commitView.files[0])).lines.length, 3);

  const resolved = await resolveThread(pr, "T1", true, api);
  assert.deepEqual(resolved, { threadId: "T1", resolved: true });
});

test("本地审阅页内 CLI 对话隔离、默认绑定当前仓库并附带本地差异", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "rw-local-chat-")));
  const repoDir = await realpath(await mkdtemp(join(tmpdir(), "rw-local-repo-")));
  const cid = randomUUID();
  let seenPrompt = "",
    seenCwd = "";
  const chats = new Chats(new Store(dir), {
    agyBinary: () => "fixture",
    desktopAddress: () => "",
    desktop: async () => {
      throw Error("unexpected");
    },
    cliTurn: async (_exe, _r, cwd, _prev, prompt) => {
      seenCwd = cwd;
      seenPrompt = prompt;
      return { answer: "发现 0 个问题\n```review-findings\n[]\n```", conversation: cid };
    },
  });
  const snap = {
    scope: "local-scope-1",
    dir: repoDir,
    branch: "main",
    mode: "work" as const,
    files: [{ path: "src/index.ts" } as FileChange],
    diff: async () => ({
      lines: [{ kind: "+" as const, right: 5, text: "const ok = true;" }],
    }),
  };
  const s0 = await chats.localState(snap);
  assert.equal(s0.route.folder, repoDir);
  await chats.localStart(snap, s0.route, {
    question: "",
    review: true,
    checks: [],
  });
  for (let i = 0; i < 60; i++) {
    const st = await chats.localState(snap);
    if (!st.turns.at(-1)?.running) break;
    await delay(10);
  }
  const s1 = await chats.localState(snap);
  assert.equal(seenCwd, repoDir);
  assert.match(seenPrompt, /review-findings/);
  assert.match(seenPrompt, /src\/index\.ts/);
  assert.match(s1.turns[0].answer, /发现 0 个问题/);
});

test("系统剪贴板写入适配不同平台并拦截超长内容", async () => {
  const calls: Array<{ cmd: string; args: string[]; input: Buffer }> = [];
  await writeSystemClipboard("中文 Review 提示词", "win32", async (cmd, args, input) => {
    calls.push({ cmd, args, input });
    if (cmd !== "clip.exe") throw Error("ps unavailable");
  });
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["powershell.exe", "pwsh.exe", "clip.exe"],
  );
  assert.equal(calls[0].input.toString("utf8"), "中文 Review 提示词");
  assert.deepEqual(calls[2].input.subarray(0, 2), Buffer.from([0xff, 0xfe]));
  assert.equal(calls[2].input.subarray(2).toString("utf16le"), "中文 Review 提示词");

  const macCalls: string[] = [];
  await writeSystemClipboard("mac copy", "darwin", async (cmd) => {
    macCalls.push(cmd);
  });
  assert.deepEqual(macCalls, ["pbcopy"]);

  await assert.rejects(
    writeSystemClipboard("a".repeat(200001), "win32", async () => {}),
    /过长/,
  );
});
