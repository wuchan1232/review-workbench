import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../src/state";
import {
  Chats,
  validateRoute,
  context,
  repoKey,
  threadKey,
} from "../src/threads";
import { cliTurn, desktopAddress, cliArgs } from "../src/conversation";
import type { Pull, Route, FileChange } from "../src/types";
const temp = async () =>
  realpath(await mkdtemp(join(tmpdir(), "工作台 记录-")));
const pr = {
  url: "https://github.com/example/project/pull/7",
  viewer: "alice",
  sha: "a".repeat(40),
  baseSha: "b".repeat(40),
  title: "说明",
  body: "PR content",
  total: 1,
} as Pull;
const route: Route = { engine: "cli", project: "", folder: "" };
const v = {
  files: [{ path: "src/主页.ts" } as FileChange],
  diff: async () => ({
    lines: [{ right: 3, kind: "+" as const, text: "const x = 1" }],
  }),
};
const q = {
  question: "改了什么？",
  review: false,
  checks: [{ name: "ci", state: "failure" }],
};
async function done(c: Chats) {
  for (let i = 0; i < 150; i++) {
    const { turns } = await c.state(pr);
    if (!turns.at(-1)?.running) return turns;
    await delay(10);
  }
  throw Error("still running");
}
test("临时对话仅在当前服务复用。按账号、仓库、PR、版本、项目隔离并恢复记录", async () => {
  const dir = await temp(),
    store = new Store(dir);
  const seen: (string | undefined)[] = [];
  const cid = randomUUID();
  const api = {
    agyBinary: () => "fixture",
    desktopAddress: () => "",
    desktop: async () => {
      throw Error("unexpected");
    },
    cliTurn: async (
      _exe: string,
      _r: Route,
      _cwd: string,
      prev: string | undefined,
      prompt: string,
    ) => {
      assert.match(prompt, /src\/主页.ts/);
      assert.match(prompt, /failure/);
      seen.push(prev);
      return { answer: "回答", conversation: cid };
    },
  };
  const a = new Chats(store, api);
  assert.deepEqual((await a.state(pr)).route, route);
  await a.start(pr, v, route, q);
  assert.equal((await done(a))[0].answer, "回答");
  await a.start(pr, v, route, q);
  assert.equal((await done(a)).length, 2);
  const b = new Chats(store, api);
  assert.equal((await b.state(pr)).turns.length, 0);
  const bound = { ...route, folder: await temp() };
  await b.choose(pr, bound);
  await assert.rejects(b.start(pr, v, route, q), /已变化/);
  await b.start(pr, v, bound, { ...q, review: true });
  assert.match((await done(b))[0].question, /审查 PR/);
  const c = new Chats(store, api);
  assert.equal((await c.state(pr)).turns.length, 1);
  await c.start(pr, v, bound, q);
  assert.equal((await done(c)).length, 2);
  assert.deepEqual(seen, [undefined, cid, undefined, cid]);
  assert.doesNotMatch(await readFile(store.file, "utf8"), /回答|改了什么/);
  for (const patch of [
    { url: pr.url.slice(0, -1) + "8" },
    { sha: "c".repeat(40) },
    { baseSha: "d".repeat(40) },
  ]) {
    const other = { ...pr, ...patch };
    assert.equal(repoKey(other), repoKey(pr));
    assert.notEqual(threadKey(other, bound), threadKey(pr, bound));
    assert.deepEqual((await c.state(other)).route, bound);
    assert.equal((await c.state(other)).turns.length, 0);
  }
  for (const patch of [
    { viewer: "other" },
    { url: pr.url.replace("project", "other") },
  ]) {
    const state = await c.state({ ...pr, ...patch });
    assert.deepEqual(state.route, route);
    assert.equal(state.turns.length, 0);
  }
  await c.choose(pr, { ...bound, project: "其他项目" });
  assert.equal((await c.state(pr)).turns.length, 0);
});
test("桌面服务仅接受本机显式配置，指定项目只创建一次，未绑定不传 projectId", async () => {
  assert.equal(desktopAddress({ ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:123" }), "");
  for (const host of [
    "attacker.example:443",
    "localhost:80@remote",
    "127.0.0.1:123/other",
  ])
    assert.equal(
      desktopAddress({
        ANTIGRAVITY_LS_ADDRESS: host,
        ANTIGRAVITY_CSRF_TOKEN: "fixture",
      }),
      "",
    );
  const calls: any[] = [];
  const c = new Chats(new Store(await temp()), {
    agyBinary: () => undefined,
    desktopAddress: () => "fixture",
    cliTurn,
    desktop: async (method, args) => {
      calls.push({ method, args });
      return method === "CreateConversation"
        ? { id: randomUUID() }
        : { state: { runState: "RUN_STATE_IDLE" } };
    },
  });
  for (const project of ["", "project-id"]) {
    const r: Route = { engine: "desktop", folder: "", project };
    await c.choose(pr, r);
    await c.start(pr, v, r, q);
    await assert.rejects(c.start(pr, v, r, q), /等待/);
    await delay(3200);
    assert.match((await done(c))[0].answer, /已在 AGY 创建/);
  }
  assert.equal(calls.length, 4);
  assert.ok(!("projectId" in calls[0].args));
  assert.equal(calls[2].args.projectId, "project-id");
  assert.match(calls[2].args.prompt[0].text, /const x/);
});
test("项目路径与参数校验，范围提示，超长变更截断", async () => {
  for (const folder of ["../tmp", "//server/share", "\\\\server\\folder"])
    await assert.rejects(validateRoute({ ...route, folder }));
  await assert.rejects(validateRoute({ ...route, project: "--other" }));
  assert.throws(() => cliArgs(route, "--continue"));
  assert.ok(
    cliArgs({ ...route, project: "世界 书" }).includes("--project=世界 书"),
  );
  const result = await context(
    { ...pr, total: 3 },
    {
      ...v,
      diff: async () => ({ lines: [{ kind: "+", text: "x".repeat(90000) }] }),
    },
    q,
  );
  assert.match(result, /部分差异/);
  assert.ok(result.length < 43000);
});
test("真实子进程模拟 CLI，中文通过标准输入传入，过滤工具事件，正确解析流与最终回答", async () => {
  const cwd = await temp(),
    id = randomUUID(),
    chunks: string[] = [];
  const launch = ((exe: string, argv: string[], opts: object) => {
    assert.ok(!argv.join().includes(q.question));
    assert.ok(argv.includes("plan"));
    assert.ok(!argv.includes("--dangerously-skip-permissions"));
    const program = [
      'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));',
      'if(s.event!=="user"||s.message.content!=="改了什么？")process.exit(2);',
      'console.log(JSON.stringify({event:"step_update",step_update:{step_type:"tool",text_delta:"工具"}}));',
      'console.log(JSON.stringify({event:"step_update",step_update:{step_type:"agent_response",text_delta:"开头"}}));',
      'process.stdout.write(JSON.stringify({event:"result",result:{status:"SUCCESS",response:"完整回答",conversation_id:"' +
        id +
        '"}}))',
    ].join("\n");
    return spawn(process.execPath, ["-e", program], opts);
  }) as typeof spawn;
  assert.deepEqual(
    await cliTurn(
      "mock",
      route,
      cwd,
      undefined,
      q.question,
      (s) => chunks.push(s),
      new AbortController().signal,
      launch,
    ),
    { answer: "完整回答", conversation: id },
  );
  assert.deepEqual(chunks, ["开头"]);
  const controller = new AbortController();
  const running = cliTurn(
    "mock",
    route,
    cwd,
    undefined,
    q.question,
    () => {},
    controller.signal,
    launch,
  );
  controller.abort();
  await assert.rejects(running, /已停止/);
});
