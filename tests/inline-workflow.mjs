import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { testHost } from "./test-host.mjs";

async function pageHTML() {
  if (process.argv[2] !== "--source")
    return readFile(join(process.argv[2] || ".", "dist/app.html"), "utf8");
  const files = (
    await build({
      entryPoints: ["src/main.tsx"],
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      outfile: "test.js",
      define: { "process.env.NODE_ENV": '"production"' },
    })
  ).outputFiles;
  const asset = (ext) => files.find((f) => f.path.endsWith(ext)).text;
  return (
    "<style>" +
    asset(".css") +
    '</style><div id="root"></div><script>' +
    asset(".js").replaceAll("</script", "<\\/script") +
    "</script>"
  );
}
const html = await pageHTML();
const pr = {
  url: "https://github.com/example/demo/pull/1",
  title: "Inline fixture",
  time: new Date().toISOString(),
  author: "someone",
  viewer: "octo",
  sha: "1".repeat(40),
  baseSha: "2".repeat(40),
  state: "已打开",
  head: "feature",
  base: "main",
  total: 2,
  body: "summary",
  plus: 2,
  minus: 2,
  labels: [],
  auth: true,
};
let failOnce = true;
let replied = false;
let threadResolved = false;
const expandedCalls = [];
const resolvedCalls = [];
const files = [".github/workflows/one.ts", "two.ts"].map((path, i) => ({
  path,
  stage: "PR",
  id: String(i + 1).repeat(32),
  stamp: "stamp",
  status: "M",
  plus: 1,
  minus: 1,
  binary: false,
}));
const lines = [
  { kind: "-", left: 1, text: "const mode = 'old';" },
  { kind: "+", right: 1, text: "const mode = 'new';" },
  { kind: " ", right: 2, left: 2, text: "context" },
];
const progress = { text: {}, notes: {}, done: {} };
const reviewFor = pr.sha + ":" + pr.baseSha;
const blocked = [],
  previews = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1340, height: 780 },
  });
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => blocked.push(e.message));
  await page.route("**/*", (r) =>
    r.request().url() === "https://host.invalid/"
      ? r.fulfill({
          contentType: "text/html",
          body: '<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
        })
      : r.abort(),
  );
  await page.goto("https://host.invalid/");
  await page.exposeFunction("rpc", ({ name, arguments: a }) => {
    const result = (value) => ({ content: [], structuredContent: { value } });
    switch (name) {
      case "rw_init":
        return result({ repos: [], last: "", saved: [] });
      case "rw_account":
        return result({
          state: "connected",
          login: pr.viewer,
          users: [pr.viewer],
          saved: [],
        });
      case "rw_dashboard":
        return result({
          login: pr.viewer,
          repo: "",
          repos: [],
          mine: [pr],
          warnings: [],
        });
      case "rw_overview":
        return result({ pr, session: pr.url });
      case "rw_files":
        return result({ pr, session: pr.url, scope: pr.url, files, progress });
      case "rw_diff":
        if (failOnce) {
          failOnce = false;
          return {
            isError: true,
            content: [{ type: "text", text: "mock unavailable" }],
          };
        }
        return result({ lines, total: lines.length });
      case "rw_reply_prepare":
        assert.equal(a.root, "44");
        assert.equal(a.body, "thread response");
        return result({
          root: a.root,
          body: a.body,
          original: "remote",
          author: "dev",
          location: "one.ts · 新行 1",
          sha: pr.sha,
          url: pr.url,
          viewer: pr.viewer,
          ticket: "reply-only",
        });
      case "rw_reply_confirm":
        assert.equal(a.ticket, "reply-only");
        assert.ok(!replied);
        replied = true;
        return result(true);
      case "rw_activity":
        return result({
          warnings: [],
          checks: [],
          comments: [
            {
              author: "dev",
              time: pr.time,
              path: files[0].path,
              body: "remote",
              replies: replied
                ? [
                    {
                      author: pr.viewer,
                      body: "thread response",
                      time: pr.time,
                    },
                  ]
                : [],
              line: 1,
              anchor: {
                id: "44",
                threadId: "thread-44",
                resolved: threadResolved,
                sha: pr.sha,
                side: "RIGHT",
                status: "current",
              },
            },
          ],
        });
      case "rw_pull_stack":
        return result({ members: [], partial: false });
      case "rw_chat_state":
        return result({
          route: { engine: "cli", folder: "", project: "" },
          cli: true,
          desktop: false,
          projects: [],
          turns: [],
        });
      case "rw_preferences":
        return result(a);
      case "rw_file_lines":
        expandedCalls.push({ file: a.file, startLine: a.startLine, endLine: a.endLine });
        return result({
          lines: [{ line: a.startLine, text: "expanded context" }],
          totalLines: a.endLine + 10,
        });
      case "rw_thread_resolve":
        threadResolved = !!a.resolve;
        resolvedCalls.push({ threadId: a.threadId, resolve: !!a.resolve });
        return result({ threadId: a.threadId, resolved: threadResolved });
      case "rw_clipboard_copy":
        return result({ ok: true });
      case "rw_progress":
        return result(progress);
      case "rw_save": {
        const c = a.change;
        if (c.kind === "text") {
          progress.text[c.field] = c.body;
          return result({});
        }
        assert.equal(c.kind, "note");
        const f = files.find((x) => x.id === c.file);
        const id = c.file + c.side + c.line;
        if (c.body.trim())
          progress.notes[id] = {
            ...c,
            path: f.path,
            stamp: f.stamp,
            stage: f.stage,
            reviewFor: c.inReview ? reviewFor : undefined,
          };
        else delete progress.notes[id];
        return result({ key: id });
      }
      case "rw_prepare": {
        const notes = Object.values(progress.notes).filter((n) =>
          a.op === "inline"
            ? n.file === a.target.file &&
              n.side === a.target.side &&
              n.line === a.target.line
            : n.reviewFor === reviewFor,
        );
        previews.push({ op: a.op, notes });
        return result({
          ticket: "mock",
          body: a.op === "inline" ? "" : progress.text.review,
          notes,
        });
      }
      default:
        blocked.push(name);
        throw Error(name);
    }
  });
  await page.addScriptTag({ content: (await testHost()).outputFiles[0].text });
  await page.evaluate(
    (html) =>
      window.launch(
        html,
        { structuredContent: { key: "test" }, content: [] },
        false,
      ),
    html,
  );
  const r = page.frameLocator("iframe");
  await r.locator('[data-group="mine"] .choices button').first().click();
  await r.getByRole("button", { name: /^更改\s*\+/ }).click();
  await r.getByText("在 GitHub 查看更改", { exact: true }).waitFor();
  await r.getByText("重试加载差异", { exact: true }).click();
  const oneCard = r.locator("#diff-card-" + files[0].id);
  await oneCard.locator(".cell.add").waitFor();
  assert.equal(await oneCard.locator(".wd-del").count(), 1);
  assert.equal(await oneCard.locator(".wd-add").count(), 1);
  assert.equal(await r.locator(".diff [role=alert]").count(), 0);
  const folder = r
    .locator(".files")
    .getByRole("button", { name: ".github/workflows", exact: true });
  await folder.click();
  assert.equal(await r.locator(".file").count(), 1);
  const search = r.getByLabel("筛选文件", { exact: true });
  await search.fill("one.ts");
  await search.press("ArrowDown");
  assert.equal(await r.locator(".file button:focus").count(), 1);
  await search.press("Enter");
  await search.press("Escape");
  assert.equal(await folder.getAttribute("aria-expanded"), "true");
  await r.getByTitle("Split", { exact: true }).click();
  const left = oneCard.getByLabel("在对照行 2添加批注", { exact: true });
  await left.press("Enter");
  await oneCard.locator(".comment textarea").press("Escape");
  assert.ok(await left.evaluate((el) => el === document.activeElement));
  await r.getByTitle("Unified", { exact: true }).click();
  const filter = r.getByTitle("仅看有 GitHub 讨论的文件");
  await filter.click();
  assert.equal(await r.locator(".file").count(), 1);
  await filter.click();
  assert.equal(await r.locator(".file").count(), 2);
  await oneCard.locator(".remote-thread summary").click();
  await oneCard.getByRole("button", { name: "回复 @dev" }).click();
  const reply = oneCard.getByLabel("回复 @dev");
  await reply.fill("thread response");
  await oneCard.getByText("预览回复", { exact: true }).click();
  const preview = r.getByRole("dialog");
  await preview.getByText("返回编辑", { exact: true }).waitFor();
  assert.ok((await preview.innerText()).includes(pr.url));
  assert.ok((await preview.innerText()).includes(pr.sha.slice(0, 12)));
  assert.equal(
    await preview.evaluate((e) => document.activeElement.textContent.trim()),
    "返回编辑",
  );
  await preview.getByText("返回编辑", { exact: true }).click();
  assert.equal(await reply.inputValue(), "thread response");
  assert.equal(replied, false);
  await oneCard.getByText("预览回复", { exact: true }).click();
  await preview.getByText("确认回复", { exact: true }).click();
  await oneCard.locator(".remote-reply").getByText("thread response").waitFor();
  assert.equal(replied, true);
  await oneCard.getByRole("button", { name: "标记已解决", exact: true }).click();
  await oneCard.getByRole("button", { name: "重开讨论", exact: true }).waitFor();
  assert.deepEqual(resolvedCalls, [{ threadId: "thread-44", resolve: true }]);
  await oneCard.getByRole("button", { name: "重开讨论", exact: true }).click();
  await oneCard.getByRole("button", { name: "标记已解决", exact: true }).waitFor();
  assert.deepEqual(progress.notes, {});
  async function write(label, body, button) {
    await oneCard.getByRole("button", { name: label, exact: true }).click();
    await oneCard.locator(".comment textarea").fill(body);
    await oneCard
      .locator(".comment:has(textarea)")
      .getByRole("button", { name: button, exact: true })
      .click();
  }
  await write("在新行 1添加批注", "private", "保存批注");
  await write("在旧行 1添加批注", "first", "开始审查");
  await write("在新行 2添加批注", "second", "加入审查");
  assert.equal(await oneCard.locator(".rw-review-badge").count(), 2);
  await oneCard.getByText("查看审查草稿", { exact: true }).first().click();
  const modal = r.getByRole("dialog");
  assert.equal(await modal.locator("input:checked").count(), 2);
  await modal.locator("textarea").fill("summary");
  await modal.getByText("预览审查", { exact: true }).click();
  await modal.getByText("确认发布", { exact: true }).waitFor();
  assert.equal(previews[0].op, "COMMENT");
  assert.deepEqual(
    previews[0].notes.map((n) => n.body),
    ["first", "second"],
  );
  assert.doesNotMatch(await modal.innerText(), /private/);
  await modal.getByText("取消", { exact: true }).click();
  await write("在新行 1添加批注", "private revised", "单独评论…");
  await modal.getByText("确认发布", { exact: true }).waitFor();
  assert.equal(previews[1].op, "inline");
  assert.deepEqual(
    previews[1].notes.map((n) => n.body),
    ["private revised"],
  );
  await modal.getByText("取消", { exact: true }).click();
  assert.equal(await r.locator(".rw-review-badge").count(), 2);

  // 上下文行展开与多行 Shift+Click 区间批注
  await oneCard.locator(".hunk-expand-btn").first().click();
  await oneCard.getByText("expanded context", { exact: true }).waitFor();
  assert.equal(expandedCalls.length, 1);
  await oneCard.getByRole("button", { name: "在新行 2添加批注", exact: true }).click();
  await oneCard
    .getByRole("button", { name: "在新行 3添加批注", exact: true })
    .click({ modifiers: ["Shift"] });
  await oneCard.locator(".comment textarea").fill("range note");
  await oneCard
    .locator(".comment:has(textarea)")
    .getByRole("button", { name: "保存批注", exact: true })
    .click();
  const savedRange = Object.values(progress.notes).find((n) => n.body === "range note");
  assert.equal(savedRange?.startLine, 2);
  assert.equal(savedRange?.line, 3);

  // Ctrl+P 快速跳转文件弹窗
  await r.getByRole("button", { name: "快速跳转文件", exact: true }).click();
  const jumpInput = r.getByRole("textbox", { name: "快速跳转文件", exact: true });
  await jumpInput.fill("two.ts");
  await jumpInput.press("Enter");
  await r.getByRole("dialog").waitFor({ state: "detached" });
  await r.locator("#diff-card-" + files[1].id).waitFor();

  assert.deepEqual(blocked, []);
  console.log(
    "行内审查通过 · 本地批注、多行区间、词级高亮、上下文展开、解决讨论、快跳与预览均通过，无真实发送",
  );
} finally {
  await browser.close();
}
