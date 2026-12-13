import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { testHost } from "./test-host.mjs";

// Exercise the packaged UI only. No real MCP tools, CLI calls or external requests.
const html = await readFile(
  join(process.argv[2] || ".", "dist/app.html"),
  "utf8",
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", (r) =>
    r.request().url() === "https://host.invalid/"
      ? r.fulfill({
          contentType: "text/html",
          body: '<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
        })
      : r.abort(),
  );
  await page.goto("https://host.invalid/");
  const prs = ["first", "second"].map((title, n) => ({
    title,
    url: "https://github.com/example/sample/pull/" + (n + 1),
    time: new Date().toISOString(),
    author: "demo",
    viewer: "reviewer",
    base: "main",
    head: "topic",
    sha: String(n + 1).repeat(40),
    baseSha: "c".repeat(40),
    body: "body",
    state: "已打开",
    labels: [],
    total: 0,
    plus: 0,
    minus: 0,
    auth: true,
  }));
  const history = Array.from({ length: 11 }, (_, i) => ({
    question: "问题 " + i,
    answer: "答复 " + i + "\\n\\n" + "内容。".repeat(70),
  }));
  const drafts = new Map();
  const blocked = [];
  let finish = false;
  await page.exposeFunction("rpc", ({ name, arguments: a }) => {
    const result = (value) => ({ content: [], structuredContent: { value } });
    const pr = prs.find((p) => p.url === (a.url || a.session));
    const progress = {
      notes: {},
      done: {},
      text: { question: drafts.get(a.session) || "" },
    };
    switch (name) {
      case "rw_init":
        return result({ repos: [], last: "", saved: [] });
      case "rw_account":
        return result({
          state: "connected",
          login: "reviewer",
          users: ["reviewer"],
          saved: [],
        });
      case "rw_dashboard":
        return result({
          login: "reviewer",
          repos: [],
          repo: "",
          mine: prs,
          warnings: [],
        });
      case "rw_overview":
        return result({ session: pr.url, pr });
      case "rw_files":
        return result({
          session: pr.url,
          scope: pr.url,
          files: [],
          progress,
          pr,
        });
      case "rw_activity":
        return result({ checks: [], comments: [], warnings: [] });
      case "rw_pull_stack":
        return result({ members: [], partial: false });
      case "rw_progress":
        return result(progress);
      case "rw_clipboard_copy":
        return result({ ok: true });
      case "rw_save":
        assert.equal(a.change.field, "question");
        drafts.set(a.session, a.change.body);
        return result({});
      case "rw_chat_state":
        return result({
          route: { engine: "cli", folder: "", project: "" },
          cli: true,
          desktop: false,
          projects: [],
          turns:
            pr === prs[0]
              ? [
                  ...history,
                  {
                    question: "末条",
                    answer: finish ? "已经完成" : "进行中",
                    running: !finish,
                  },
                ]
              : [],
        });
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
  const pick = (i) =>
    r.locator('[data-group="mine"] .choices button').nth(i).click();
  const input = r.getByLabel("就此拉取请求提问");
  const reopen = r.getByTitle("查看对话记录");
  const log = r.getByRole("region", { name: "本 PR 对话记录" });
  const top = () => log.evaluate((el) => el.scrollTop);
  const gap = () =>
    log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await pick(0);
  await reopen.waitFor();
  const reviewBody = r.locator("main .overview");
  const bodyHeight = () => reviewBody.evaluate((el) => el.clientHeight);
  const readingHeight = await bodyHeight();
  assert.ok(readingHeight > 100);
  assert.equal(await r.locator(".ask").count(), 1);
  assert.equal(await r.locator(".chat-panel").count(), 0);
  await reopen.click();
  await log.waitFor();
  await input.fill("第一单未发送草稿");
  assert.equal(await bodyHeight(), readingHeight, "展开对话不挤动 PR 正文");
  assert.ok((await top()) > 0 && (await gap()) < 2);
  await log.evaluate((el) => (el.scrollTop = 78));
  const latest = r.getByTitle("回到最新消息");
  await latest.waitFor();
  await r.getByTitle("收起对话").click();
  assert.equal(await input.inputValue(), "第一单未发送草稿");
  assert.equal(await r.locator('.pr-chat[data-presentation="bar"]').count(), 1);
  assert.equal(await log.count(), 0);
  assert.equal(await bodyHeight(), readingHeight, "收成标题条不挤动正文");
  await r.getByTitle("缩成气泡").click();
  const bubble = r.getByRole("button", { name: "打开 PR 对话" });
  await bubble.waitFor();
  assert.equal(await bodyHeight(), readingHeight, "缩成气泡不改变正文布局");
  assert.equal(await input.count(), 0);
  assert.equal(
    await r.locator('.pr-chat[data-presentation="bubble"]').count(),
    1,
  );
  await bubble.click();
  await r.locator('.pr-chat[data-presentation="expanded"]').waitFor();
  assert.equal(await input.inputValue(), "第一单未发送草稿");
  await latest.waitFor();
  assert.ok(Math.abs((await top()) - 78) < 2);
  finish = true;
  await log
    .getByText("已经完成", { exact: true })
    .waitFor({ state: "attached" });
  assert.ok(Math.abs((await top()) - 78) < 2);
  await latest.click();
  assert.ok((await gap()) < 2);
  const grip = r.locator(".dock-resize");
  const panelBounds = () => r.locator(".pr-chat").boundingBox();
  const beforeResize = await panelBounds();
  const handle = await grip.boundingBox();
  assert.ok(beforeResize && handle);
  const x = handle.x + handle.width / 2,
    y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 65, { steps: 6 });
  await page.mouse.up();
  const afterResize = await panelBounds();
  assert.ok(
    afterResize && afterResize.height > beforeResize.height + 15,
    "向上调整只增大对话浮层",
  );
  assert.equal(await bodyHeight(), readingHeight);
  // The same six-dot surface has two distinct gestures: click for the
  // one review-dock option, drag to dock. Neither may send or change PRs.
  const dots = r.getByRole("button", { name: "对话选项" });
  const item = r.getByRole("menuitem", { name: "最小化输入框" });
  const dock = r.locator(".pr-chat");
  const pane = await r.locator("main").boundingBox();
  assert.ok(pane);
  await dots.press("Enter");
  await item.waitFor();
  assert.equal(await r.locator('.dock-options [role="menuitem"]').count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await item.count(), 0);
  assert.equal(await log.count(), 1);
  const dragFrom = async (control, x, y, cancel = false) => {
    const box = await control.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 7 });
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  const widthEdge = r.getByRole("separator", { name: "调整对话宽度" }).first();
  await dragFrom(widthEdge, afterResize.x + 100, afterResize.y + 100);
  const narrow = await panelBounds();
  assert.ok(narrow && narrow.width < afterResize.width - 70);
  await dragFrom(dots, pane.x + 48, pane.y + 80, true);
  assert.equal(await dock.getAttribute("data-free"), null);
  assert.equal(await item.count(), 0);
  assert.equal(await log.count(), 1);
  await dragFrom(dots, pane.x + 48, pane.y + 80);
  assert.equal(await dock.getAttribute("data-free"), "true");
  assert.equal(await item.count(), 0);
  const movedPanel = await panelBounds();
  assert.ok(
    movedPanel &&
      movedPanel.x < pane.x + 120 &&
      movedPanel.y < pane.y + 160,
    "自由拖动后停留在拖放坐标而不强制弹回",
  );
  await widthEdge.press("ArrowLeft");
  assert.ok((await panelBounds()).width > movedPanel.width);
  await dots.click();
  await r.getByRole("menuitem", { name: "重置默认位置" }).click();
  assert.equal(await dock.getAttribute("data-free"), null);
  await dots.click();
  await item.click();
  await bubble.waitFor();
  assert.equal(await dock.getAttribute("data-free"), null);
  await dragFrom(bubble, pane.x + 60, pane.y + 120);
  assert.equal(await dock.getAttribute("data-free"), "true");
  const movedBubble = await bubble.boundingBox();
  assert.ok(
    movedBubble &&
      Math.abs(movedBubble.x - (pane.x + 60)) < 25 &&
      Math.abs(movedBubble.y - (pane.y + 120)) < 25,
  );
  await bubble.click();
  await log.waitFor();
  assert.equal(await dock.getAttribute("data-free"), null);
  await dragFrom(
    r.getByTitle("收起对话"),
    pane.x + pane.width - 60,
    pane.y + 100,
  );
  assert.equal(await dock.getAttribute("data-free"), "true");
  assert.equal(await log.count(), 1);
  assert.equal(await bodyHeight(), readingHeight);
  assert.equal(await input.inputValue(), "第一单未发送草稿");
  await r.getByRole("button", { name: "收起对话" }).click();
  await input.click();
  await log.waitFor();
  assert.equal(await input.inputValue(), "第一单未发送草稿");
  for (const [width, height] of [
    [360, 640],
    [320, 400],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    const box = await input.boundingBox();
    assert.ok(
      box && box.y + box.height <= height && box.width > 40,
      JSON.stringify(box),
    );
    assert.ok(
      await log.evaluate(
        (el) => el.clientHeight > 40 && el.scrollHeight > el.clientHeight,
      ),
    );
  }
  await pick(1);
  await r.getByRole("heading", { name: "second" }).waitFor();
  await input.waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(await log.count(), 0);
  assert.equal(await reopen.count(), 0);
  assert.equal(await r.locator(".chat-heading").count(), 0);
  assert.equal(await r.locator(".chat-panel").count(), 0);
  assert.equal(await r.getByTitle("缩成气泡").count(), 1);
  await r.getByTitle("缩成气泡").click();
  await bubble.waitFor();
  await bubble.click();
  await input.waitFor();
  assert.equal(await r.locator(".chat-panel").count(), 0);
  await input.fill("第二单草稿");
  assert.equal(await r.locator(".chat-panel").count(), 0);
  await pick(0);
  await reopen.waitFor();
  assert.equal(await input.inputValue(), "第一单未发送草稿");
  assert.deepEqual(blocked, []);
  console.log(
    "PR 对话通过 · 单一输入框、历史独立滚动、标题条与气泡切换、草稿恢复、回答完成不抢位置、窄屏、跨 PR 草稿隔离，未发送",
  );
} finally {
  await browser.close();
}
