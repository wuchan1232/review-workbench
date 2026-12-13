import { chromium } from "playwright-core";
import { testHost } from "./test-host.mjs";
import assert from "node:assert/strict";
import { fixture, client } from "./setup.mjs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
const demo = fixture();
// Launch from a directory without a .git child, as in an unbound global page.
const c = await client(
  { ...demo, parent: join(demo.dir, "src") },
  process.argv[2],
);
let browser;
try {
  const resource = (
    await c.readResource({ uri: "ui://review-workbench/app.html" })
  ).contents[0];
  const entry = await c.callTool({
    name: "open_review_workbench",
    arguments: {},
  });
  const bundle = await testHost();
  await mkdir("test-results", { recursive: true });
  const scale = Number(process.env.TEST_SCALE || 1);
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--force-device-scale-factor=" + scale],
  });
  const icon = await readFile(join(process.argv[2] || ".", "assets/logo.svg"));
  const iconPage = await browser.newPage({
    viewport: { width: 168, height: 48 },
    deviceScaleFactor: 2,
  });
  for (const theme of ["dark", "light"]) {
    await iconPage.emulateMedia({ colorScheme: theme });
    await iconPage.setContent(
      `<body style="margin:0;color-scheme:${theme};background:${theme === "dark" ? "#111318" : "#ffffff"};color:${theme === "dark" ? "#cbd3e0" : "#5e6a7e"};font:500 13px 'Microsoft YaHei UI';display:flex;align-items:center;height:100%;gap:9px;padding-left:18px"><img width="16" height="16" src="data:image/svg+xml;base64,${icon.toString("base64")}">代码审查`,
    );
    await iconPage.locator("img").evaluate((el) => el.decode());
    await iconPage.screenshot({ path: `test-results/icon-${theme}.png` });
  }
  await iconPage.close();
  const errors = [];
  const writes = [];
  const mockPR = {
    url: "https://github.com/example/example/pull/123",
    title: "CI：后端测试逐文件运行，前端加类型检查",
    author: "reviewer",
    time: new Date(Date.now() - 23 * 3600000).toISOString(),
    created: new Date(Date.now() - 26 * 3600000).toISOString(),
    plus: 204,
    minus: 0,
    sha: "a".repeat(40),
    head: "ci/backend-tests-typecheck",
    base: "main",
    state: "已打开",
    auth: true,
    body: "**之前**，只有前端构建和发布检查会在提交后自动运行。后端的 98 个测试文件需要手动执行，类型错误也可能在合并后才被发现。\n\n**之后**，每次 push 和 PR 都会运行 `backend-tests`，逐个执行 `backend/tests/test_*.py`。前端新增 `pnpm typecheck:studio`，发现类型错误时会在检查列表中标出。\n\n## 怎么做的\n\n- 每个测试文件在独立进程中运行，避免模块替换影响其他测试。\n- 保留现有构建任务，类型检查失败时显示具体的文件和行号。\n- Windows 运行时测试与后端检查并行执行。\n\n检查通过后可以在更改页查看完整的工作流配置。",
    labels: [],
    total: 1,
  };
  for (const chat of [false, true]) {
    const page = await browser.newPage({
      viewport: { width: chat ? 392 : 1340, height: 780 },
      deviceScaleFactor: scale,
    });
    page.setDefaultTimeout(8000);
    await page.clock.install();
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 240));
    });
    await page.route("https://host.invalid/", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Test Host</title>",
      }),
    );
    await page.goto("https://host.invalid/");
    page.on("request", (r) => {
      if (/^https?:/.test(r.url())) errors.push("外部请求 " + r.url());
    });
    let mergeBlocked = false;
    let openedCheck;
    const checkUrl = mockPR.url + "/checks?check_run_id=71";
    let old;
    let requests = 0;
    let resolveSlow, resolveFiles;
    const slow = new Promise((r) => {
      resolveSlow = r;
    });
    const filesGate = new Promise((r) => {
      resolveFiles = r;
    });
    let gateFiles = false,
      resolveActivity;
    const activityGate = new Promise((r) => (resolveActivity = r));
    const turns = [];
    let route = { engine: "cli", project: "", folder: "" };
    let chatStarts = 0,
      connected = true;
    const state = () => ({
      route,
      cli: connected,
      desktop: false,
      turns,
      projects: [],
    });
    let login = chat ? "octo" : "",
      cancelled = 0,
      didSwitch = false,
      didOpen = false,
      syncs = 0,
      activities = 0;
    const items = [
      {
        url: mockPR.url,
        title: mockPR.title,
        author: mockPR.author,
        time: mockPR.time,
        preview: {
          state: mockPR.state,
          created: mockPR.created,
          head: mockPR.head,
          base: mockPR.base,
          body: mockPR.body,
        },
      },
    ];
    for (const [i, title] of [
      "feat(课程包) · 在资料库中聚合课程总览笔记",
      "自动更新 · 从应用内下载并校验签名安装包",
      "feat(search) · 让全文索引和关键词命中结果一起返回",
      "设置页增加媒体处理工具的一键安装入口",
      "feat(导出) · 直接写入 Obsidian 库，支持推送闪卡",
      "修复快速切换项目后预览内容没有更新的问题",
    ].entries()) {
      items.push({
        ...items[0],
        preview: {
          state: "已打开",
          head: "feat/collection-overview",
          base: "main",
        },
        url: mockPR.url.slice(0, -3) + (122 - i),
        title,
        time: new Date(Date.now() - (i + 1) * 86400000).toISOString(),
      });
    }
    const copiedTexts = [];
    await page.exposeFunction("launchURL", ({ url }) => {
      if (url === checkUrl) {
        openedCheck = url;
        return {};
      }
      assert.equal(url, "https://github.com/login/device");
      didOpen = true;
      return {};
    });
    await page.exposeFunction("rpc", async ({ name, arguments: args }) => {
      const result = (value) => ({
        content: [{ type: "text", text: "OK" }],
        structuredContent: { value },
      });
      if (name === "rw_clipboard_copy") {
        copiedTexts.push(args.text);
        return result({ ok: true });
      }
      if (name === "rw_chat_context")
        return result(mockPR.sha + " " + args.question + " · src/主页.ts");
      if (name === "rw_chat_state") {
        if (turns.at(-1)?.running && turns.at(-1)?.question !== "等待停止")
          Object.assign(turns.at(-1), {
            running: false,
            answer: "已核对 `src/主页.ts`，建议为独立进程添加测试。",
          });
        return result(state());
      }
      if (name === "rw_chat_route") {
        route = args.route;
        return result(state());
      }
      if (name === "rw_chat_start") {
        assert.ok(args.key);
        assert.deepEqual(route, args.route);
        assert.equal(args.checks[0].state, "failure");
        if (!chatStarts)
          assert.ok(args.review && args.question.includes("测试隔离"));
        chatStarts++;
        turns.push({ question: args.question, answer: "", running: true });
        return result(state());
      }
      if (name === "rw_chat_stop") {
        Object.assign(turns.at(-1), { running: false, error: "已停止" });
        return result(true);
      }
      if (name === "rw_account")
        return result({
          login,
          state: login ? "connected" : "signedOut",
          users: login ? ["octo", "demo"] : [],
          saved: [],
        });
      if (name === "rw_login") {
        assert.ok(args.key);
        if (args.action === "cancel") {
          cancelled++;
          return result({ state: "failed" });
        }
        if (args.action === "begin")
          return result({ id: "sample", state: "waiting" });
        if (didOpen) {
          login = "octo";
          return result({ id: "sample", state: "done" });
        }
        return result({ id: "sample", state: "waiting", code: "TEST-CODE" });
      }
      if (name === "rw_switch") {
        assert.equal(args.from, "octo");
        assert.equal(args.user, "demo");
        didSwitch = true;
        login = args.user;
        return result(true);
      }
      if (name === "rw_dashboard") {
        syncs++;
        return result({
          login,
          repo: args.repo,
          repos: ["example/example"],
          warnings: [],
          mine: items,
          requested: [],
          team: [],
          current: args.repo ? items : undefined,
        });
      }
      if (name === "rw_list") return result(items);
      if (name === "rw_overview") {
        requests++;
        if (args.url === items[1].url) {
          await slow;
          return result({
            session: "delayed",
            pr: { ...mockPR, ...items[1], viewer: login },
          });
        }
        assert.equal(args.url, mockPR.url);
        return result({ session: "loaded", pr: { ...mockPR, viewer: login } });
      }
      if (name === "rw_files") {
        if (args.session === "delayed")
          return result({
            ...old,
            session: "related",
            pr: { ...mockPR, ...items[1], viewer: login },
            files: old.files.slice(0, 1),
          });
        assert.equal(args.session, "loaded");
        if (gateFiles) await filesGate;
        return result({
          ...old,
          pr: { ...mockPR, viewer: login },
          files: old.files.slice(0, 1),
        });
      }
      if (name === "rw_activity") {
        activities++;
        if (gateFiles) await activityGate;
      }
      if (name === "rw_activity")
        return result({
          checks: [
            {
              name: "test",
              state: "failure",
              id: "71",
              sha: mockPR.sha,
              kind: "check",
              url: checkUrl,
            },
          ],
          commits: [
            {
              title: "ci: run backend tests per file and frontend typecheck",
              sha: "7bafc5d" + "0".repeat(33),
              time: mockPR.time,
              author: mockPR.author,
            },
          ],
          comments: [
            {
              author: "reviewer",
              body: "远端当前批注",
              path: old.files[0].path,
              line: 1,
              time: mockPR.time,
              anchor: {
                id: "42",
                sha: mockPR.sha,
                side: "RIGHT",
                status: "current",
                resolved: false,
              },
              replies: [
                { author: "demo", body: "远端线程回复", time: mockPR.time },
              ],
            },
            {
              author: "reviewer",
              body: "远端过期批注",
              path: old.files[0].path,
              time: mockPR.time,
              anchor: {
                id: "43",
                originalLine: 1,
                side: "RIGHT",
                status: "outdated",
              },
            },
          ],
          warnings: [],
        });
      if (name === "rw_pull_stack")
        return result({
          members:
            args.session === old?.session
              ? [{ ...items[1], relation: "dependent" }]
              : [],
          partial: false,
        });
      if (name === "rw_metadata_prepare") {
        assert.deepEqual(args.change, { kind: "title", value: "只预览标题" });
        return result({
          ticket: "metadata-preview",
          summary: "修改 PR 标题",
          before: mockPR.title,
          after: "只预览标题",
        });
      }
      if (name === "rw_metadata_confirm") {
        writes.push(args);
        throw Error("不要确认模拟 GitHub 写入");
      }
      if (name === "rw_merge_options")
        return result({
          methods: ["merge", "squash", "rebase"],
          reason: "",
          blocking: mergeBlocked ? ["分支存在合并冲突"] : [],
          notices: [],
        });
      if (name === "rw_prepare")
        return result({ ticket: "preview", body: "", notes: [] });
      if (name === "rw_confirm") {
        writes.push(args);
        return result(old.progress);
      }
      const r = await c.callTool({ name, arguments: args });
      if (r.isError) console.error(name, r.content);
      if (name === "rw_local") old = r.structuredContent.value;
      return r;
    });
    await page.setContent(
      '<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(
      ([html, entry, chat]) => window.launch(html, entry, chat),
      [resource.text, entry, chat],
    );
    const frame = page.frameLocator("iframe");
    const shot = async (name) =>
      page.screenshot({ path: "test-results/" + name + ".png" });
    try {
      if (!chat) {
        await frame.getByText("从本地仓库开始").waitFor();
        await frame.getByText("使用 GitHub 登录", { exact: true }).waitFor();
        await page.waitForTimeout(200);
        await shot("start");
        await frame.getByText("使用 GitHub 登录", { exact: true }).click();
        await frame.getByText("GitHub 账号", { exact: true }).waitFor();
        await frame.locator("[role=dialog] button").first().click();
        await page.waitForTimeout(180);
        assert.equal(cancelled, 1);
        await frame.getByText("使用 GitHub 登录", { exact: true }).click();
        await frame.getByLabel("一次性验证码").waitFor();
        await shot("login");
        await frame.getByText("octo", { exact: true }).waitFor();
        await frame.locator(".list-group .choices button").first().waitFor();
        assert.ok(didOpen);
        const identity = frame.getByTitle("管理 GitHub 账号");
        assert.ok(
          await identity.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
        );
        await identity.click();
        await frame.getByText("demo", { exact: true }).click();
        assert.equal(didSwitch, false);
        await frame.getByText("确认切换").click();
        await frame.getByText("demo", { exact: true }).waitFor();
        assert.ok(didSwitch);
        console.log("模拟登录通过 · 取消、浏览器跳转、授权回调、账号切换");
        await frame.getByText("打开 GitHub PR", { exact: true }).click();
        const link = frame.getByLabel("GitHub PR 链接", { exact: true });
        await link.press("Enter");
        assert.equal(await frame.locator("[role=alert]").count(), 0);
        await link.fill("https://github.com/example/example");
        await link.press("Enter");
        await frame.locator("[role=alert]").waitFor();
        assert.equal(requests, 0);
        await frame.locator("[role=dialog] button").first().click();
        assert.equal(await frame.locator(".alert").count(), 0);
        await frame
          .locator("main")
          .getByText("添加本地仓库", { exact: true })
          .click();
        const folder = frame.getByLabel("本地仓库路径");
        await folder.fill('"' + demo.dir + '"');
        await frame.getByText("打开仓库", { exact: true }).click();
        await frame.locator(".cell.add").first().waitFor();
        const search = frame.locator(".search input");
        await search.fill("https://github.com/example/example");
        await search.press("Enter");
        await frame.locator("[role=alert]").waitFor();
        await frame.locator("[role=dialog] button").first().click();
        assert.equal(requests, 0);
        assert.equal(await frame.locator(".alert").count(), 0);
        assert.ok(await frame.locator(".cell.add").first().isVisible());
        await search.fill('"' + demo.parent + '"');
        await search.press("Enter");
        await frame.locator("[role=dialog]").waitFor({ state: "hidden" });
        assert.equal(await search.inputValue(), "");
        console.log("首次打开通过 · 本地路径、一级目录、错误链接不丢失审查");
      }
      await frame.locator(".cell.add").first().waitFor();
      await frame.getByTitle("Split", { exact: true }).click();
      await frame.locator(".split").first().waitFor();
      if (!chat) {
        const fileFilter = frame.getByRole("textbox", { name: "筛选文件" });
        await fileFilter.fill("不存在的文件");
        await frame.getByText("没有匹配的文件", { exact: true }).waitFor();
        await fileFilter.press("Escape");
        assert.equal(await fileFilter.inputValue(), "");
        await fileFilter.fill("-danger.txt");
        const pathMatch = frame.locator(".file button");
        assert.equal(await pathMatch.count(), 1);
        await fileFilter.press("Enter");
        assert.equal(await pathMatch.getAttribute("aria-current"), "true");
        await frame.getByRole("button", { name: "清除文件筛选" }).click();
        assert.ok((await frame.locator(".file button").count()) > 1);
        const firstFile = frame.locator(".file button").first();
        await firstFile.click();
        await frame.getByRole("button", { name: "下一个文件" }).click();
        assert.equal(await firstFile.getAttribute("aria-current"), null);
        assert.equal(
          await frame
            .locator(".file button")
            .nth(1)
            .getAttribute("aria-current"),
          "true",
        );
        const target = frame
          .locator(".file button[title='src/主页.ts']")
          .first();
        await target.click();
        await frame.locator(".cell.add .line-plus").first().focus();
        await frame.locator(".cell.add .line-plus").first().press("Enter");
        await frame
          .locator(".comment textarea")
          .fill("请把标题提取为可复用常量。");
        await shot("inline-review");
        await frame.getByText("保存批注", { exact: true }).click();
        await frame.locator(".file input").first().check();
        await frame
          .locator(".note")
          .filter({ hasText: "请把标题提取为可复用常量。" })
          .waitFor();
        await frame.locator("[role=status]").waitFor({ state: "hidden" });
        await shot("global");
        assert.equal(await frame.getByText("发送修改").count(), 0);
        await frame.getByTitle("复制结构化 Review Prompt").click();
        await frame
          .locator("[role=status]")
          .filter({ hasText: "已复制审查 Prompt" })
          .waitFor();
        assert.match(copiedTexts.at(-1) || "", /请把标题/);
        assert.equal(await frame.locator("[role=dialog] textarea").count(), 0);
        await frame.locator(".note-count").click();
        await frame.locator(".drafts").waitFor();
        const headerSpace = await frame
          .locator("main > header .grow")
          .first()
          .boundingBox();
        await page.mouse.click(
          headerSpace.x + headerSpace.width / 2,
          headerSpace.y + headerSpace.height / 2,
        );
        await frame.locator(".drafts").waitFor({ state: "detached" });
        await frame.getByText("分支变更", { exact: true }).click();
        await frame.locator(".cell.add").first().waitFor();
        await frame.getByText("最近提交", { exact: true }).click();
        await frame.locator(".local-group .choices button").nth(1).click();
        await frame.locator(".cell.add").first().waitFor();
        const settings = frame.getByTitle("视图设置");
        await settings.click();
        const menu = frame.locator(".popup");
        await menu.getByText("当前仓库 PR").click();
        await page.keyboard.press("Escape");
        await frame
          .getByLabel("GitHub 仓库", { exact: true })
          .selectOption("example/example");
        await frame.getByRole("heading", { name: mockPR.title }).waitFor();
        await frame.getByTitle("合并", { exact: true }).waitFor();
        assert.ok(syncs >= 2);
        await settings.click();
        await menu.getByText("当前仓库 PR").click();
        await page.keyboard.press("Escape");
        const group = frame
          .locator(".section-title")
          .filter({ hasText: "我创建的" });
        await group.click();
        assert.equal(await group.getAttribute("aria-expanded"), "false");
        await group.click();
        const buttons = frame.locator("[data-group=mine] .choices button");
        await page.setViewportSize({ width: 1024, height: 654 });
        await buttons.nth(1).evaluate((btn) => {
          btn.addEventListener(
            "click",
            () => {
              const t = performance.now();
              requestAnimationFrame(() => {
                window.previewMs = performance.now() - t;
                window.selectedOnFrame =
                  btn.classList.contains("selected") &&
                  !!document.querySelector("main h1");
              });
            },
            { once: true },
          );
        });
        const start = performance.now();
        await buttons.nth(1).click();
        await frame.getByRole("heading", { name: items[1].title }).waitFor();
        await frame
          .locator("[data-group=mine] button.selected")
          .filter({ hasText: items[1].title })
          .waitFor();
        console.log(
          "等待模拟网络时，点击到选中和标题可见 (含 Playwright 开销)",
          Math.round(performance.now() - start),
          "ms",
        );
        assert.equal(await frame.locator("main .spin").count(), 0);
        await shot("pr-loading");
        const frameResult = await buttons.nth(1).evaluate(() => ({
          ms: window.previewMs,
          ready: window.selectedOnFrame,
        }));
        console.log("下一帧选中与标题", frameResult);
        assert.ok(frameResult.ready);
        gateFiles = true;
        await buttons.first().click();
        await frame.getByRole("heading", { name: mockPR.title }).waitFor();
        await frame.getByText("检查加载中…").waitFor();
        const rows = frame.locator(".panel > .row");
        assert.equal(await rows.count(), 3);
        assert.match(await rows.first().innerText(), /请求审查/);
        const firstY = (await rows.first().boundingBox()).y;
        await shot("pr-checks");
        resolveActivity();
        await frame.getByText("1 项检查未通过").waitFor();
        assert.equal((await rows.first().boundingBox()).y, firstY);
        assert.equal(await rows.count(), 3);
        await frame.getByText("怎么做的", { exact: true }).waitFor();
        assert.equal(
          await frame.getByTitle("合并", { exact: true }).count(),
          0,
        );
        await frame
          .locator("header .switch")
          .getByRole("button", { name: /^更改/ })
          .click();
        await frame.locator(".pending-diff").waitFor();
        resolveSlow();
        resolveFiles();
        await frame.locator(".cell.add").first().waitFor();
        await frame.getByRole("button", { name: "摘要" }).click();
        await frame.getByRole("heading", { name: mockPR.title }).waitFor();
        assert.equal(
          await frame.getByRole("heading", { name: items[1].title }).count(),
          0,
        );
        await frame.getByText("1 项检查未通过").waitFor();
        await page.mouse.move(1100, 650);
        await frame.locator("[role=status]").waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 1024, height: 654 });
        await shot("pr");
        const metadataColors = () =>
          frame.locator(".list-group .choices button").evaluateAll((rows) =>
            rows.slice(0, 2).map((row) => {
              const color = (selector) =>
                getComputedStyle(row.querySelector(selector)).color;
              return [
                color("small"),
                color("small .cut"),
                color(".avatar"),
                color("span"),
              ];
            }),
          );
        const [selected, unselected] = await metadataColors();
        assert.deepEqual(selected, unselected);
        assert.equal(selected[0], selected[1]);
        assert.notEqual(selected[0], selected[3]);
        assert.equal(selected[2], "rgb(255, 255, 255)");
        await page.screenshot({
          path: "test-results/pr-list.png",
          clip: { x: 0, y: 98, width: 286, height: 277 },
        });
        await settings.click();
        await shot("display");
        await menu.getByText("紧凑").click();
        assert.equal(await frame.locator(".choices small").count(), 0);
        await menu.getByText("详细").click();
        await page.keyboard.press("Escape");
        await frame.getByTitle("审查", { exact: true }).click();
        await menu.locator("textarea").fill("重点检查测试隔离。");
        await shot("review");
        await menu.getByText("复制审查指令").click();
        await frame
          .locator("[role=status]")
          .filter({ hasText: "已复制审查 Prompt" })
          .waitFor();
        assert.match(copiedTexts.at(-1) || "", /重点检查测试隔离/);
        assert.equal(await frame.locator("[role=dialog] textarea").count(), 0);
        await frame.getByTitle("复制 PR 链接").click();
        await frame
          .locator("[role=status]")
          .filter({ hasText: "已复制PR 链接" })
          .waitFor();
        assert.equal(copiedTexts.at(-1), mockPR.url);
        assert.equal(await frame.locator("[role=dialog] textarea").count(), 0);
        const stackLink = frame
          .getByRole("region", { name: "关联 Pull Requests" })
          .getByRole("button")
          .first();
        await stackLink.click();
        await frame.getByRole("heading", { name: items[1].title }).waitFor();
        await frame
          .locator("[data-group=mine] .choices button")
          .filter({ hasText: mockPR.title })
          .click();
        await frame.getByRole("heading", { name: mockPR.title }).waitFor();
        await frame.getByTitle("编辑 PR 说明").click();
        const desc = frame.getByRole("textbox", { name: "PR 说明" });
        await desc.fill("**保留 Markdown 草稿**");
        await frame.getByRole("button", { name: "预览效果" }).click();
        await frame
          .getByRole("dialog")
          .getByText("保留 Markdown 草稿", { exact: true })
          .waitFor();
        await frame.getByRole("button", { name: "编辑", exact: true }).click();
        assert.equal(await desc.inputValue(), "**保留 Markdown 草稿**");
        const metaBox = await frame.getByRole("dialog").boundingBox();
        await page.mouse.click(
          Math.max(4, metaBox.x - 16),
          metaBox.y + 16,
        );
        await frame.getByRole("dialog").waitFor({ state: "detached" });
        await frame.getByTitle("编辑 PR 标题").click();
        const titleEdit = frame.getByRole("textbox", { name: "PR 标题" });
        await titleEdit.fill("只预览标题");
        await titleEdit.dispatchEvent("keydown", {
          key: "Enter",
          isComposing: true,
        });
        assert.equal(
          await frame
            .getByRole("button", { name: "确认提交到 GitHub" })
            .count(),
          0,
        );
        await titleEdit.press("Enter");
        await frame
          .getByRole("button", { name: "确认提交到 GitHub" })
          .waitFor();
        await frame
          .getByRole("dialog")
          .getByRole("button", { name: "取消", exact: true })
          .click();
        assert.deepEqual(writes, []);
        await frame.getByTitle("批准", { exact: true }).click();
        await menu.getByText("批准", { exact: true }).click();
        assert.equal(
          await frame.locator("[role=dialog] select").inputValue(),
          "APPROVE",
        );
        await frame.locator("[role=dialog] button").first().click();
        await frame.getByLabel("活动筛选").selectOption("提交");
        assert.equal(await frame.locator(".event").count(), 1);
        await frame.getByLabel("活动筛选").selectOption("全部动态");
        await frame.locator(".remote-archive").waitFor({ state: "attached" });
        assert.equal(
          await frame.locator(".remote-archive .remote-jump").count(),
          0,
        );
        await frame.locator(".remote-jump").first().click();
        await frame.locator("details[id='remote-42'][open]").waitFor();
        assert.equal(await frame.locator("details[id='remote-43']").count(), 0);
        await frame.getByRole("button", { name: "摘要" }).click();
        await frame.locator(".discussion textarea").scrollIntoViewIfNeeded();
        await shot("activity");
        const ciAsk = frame.getByRole("textbox", { name: "就此拉取请求提问" });
        await frame.getByTitle("准备给 Agent 的修复要求").click();
        assert.match(await ciAsk.inputValue(), /未通过的 CI 检查/);
        assert.equal(
          await frame.locator('.pr-chat[data-presentation="idle"]').count(),
          1,
        );
        assert.equal(await frame.locator(".chat-heading").count(), 0);
        assert.match(await ciAsk.inputValue(), /test/);
        assert.ok(
          (await ciAsk.inputValue()).includes(mockPR.sha) &&
            (await ciAsk.inputValue()).includes(checkUrl),
        );
        await frame.locator(".checks summary").click();
        await frame.getByTitle("只分析此项：test").waitFor();
        await frame.getByTitle("在 GitHub 查看检查详情：test").click();
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(openedCheck, checkUrl);
        await frame.getByTitle("只分析此项：test").click();
        assert.equal(await frame.locator(".drafts").count(), 0);
        assert.equal(chatStarts, 0);
        assert.deepEqual(writes, []);
        await shot("ci-composer");
        await frame.locator(".ask textarea").fill("说明测试范围。");
        assert.equal(await frame.getByTitle("复制问题到项目会话").count(), 0);
        const ask = frame.locator(".ask textarea");
        await ask.fill("");
        await frame.getByLabel("选择会话项目").click();
        await shot("projects");
        await frame
          .locator(".dock-settings")
          .getByTitle(demo.dir, { exact: true })
          .click();
        await frame.locator(".ask .destination[title*=application]").waitFor();
        assert.ok(
          (
            await frame.getByLabel("选择会话项目").getAttribute("title")
          ).includes(demo.dir),
        );
        await frame.getByTitle("审查", { exact: true }).click();
        await menu.getByText("开始审查").click();
        const confirm = frame.getByText("确认审查", { exact: true });
        await confirm.waitFor();
        assert.equal(chatStarts, 0);
        await confirm.click();
        await frame
          .locator(".turns .prose")
          .filter({ hasText: "已核对" })
          .waitFor();
        assert.equal(route.folder, demo.dir);
        await shot("conversation");
        await ask.fill("保留这条未发送的草稿");
        await frame
          .getByRole("button", { name: "收起对话", exact: true })
          .click();
        assert.ok(!(await frame.locator(".turns").isVisible()));
        await frame
          .getByRole("button", { name: "查看对话记录", exact: true })
          .click();
        await frame
          .locator(".turns .prose")
          .filter({ hasText: "已核对" })
          .waitFor();
        assert.equal(await ask.inputValue(), "保留这条未发送的草稿");
        assert.equal(chatStarts, 1);
        await ask.fill("等待停止");
        await ask.dispatchEvent("keydown", { key: "Enter", isComposing: true });
        assert.equal(chatStarts, 1);
        await ask.press("Enter");
        await frame.getByTitle("停止回答").click();
        await frame.getByText("已停止", { exact: true }).waitFor();
        assert.equal(chatStarts, 2);
        await frame.getByLabel("选择会话项目").click();
        connected = false;
        await frame.locator(".choice").filter({ hasText: "临时聊天" }).click();
        await ask.fill("解释这段代码");
        await ask.press("Enter");
        await frame.getByText(/未找到 AGY CLI/).waitFor();
        await frame
          .locator(".chat-panel")
          .getByText("复制问题", { exact: true })
          .click();
        await frame
          .locator("[role=status]")
          .filter({ hasText: "已复制提问内容" })
          .waitFor();
        const copiedQuestion = copiedTexts.at(-1) || "";
        assert.match(copiedQuestion, /解释这段代码/);
        assert.doesNotMatch(copiedQuestion, /重点检查测试隔离/);
        assert.equal(await frame.locator("[role=dialog] textarea").count(), 0);
        assert.equal(chatStarts, 2);
        await frame
          .locator(".chat-panel")
          .getByText("取消", { exact: true })
          .click();
        await ask.fill("");
        console.log(
          "检查卡始终三行 · 选择项目、确认审查、追问、停止、CLI 缺失通过",
        );
        await frame.locator(".overview").evaluate((el) => (el.scrollTop = 0));
        await page.evaluate(() =>
          window.bridge.setHostContext({ theme: "light" }),
        );
        await frame.locator("html[data-theme=light]").waitFor();
        assert.equal((await metadataColors())[0][0], "rgb(89, 99, 110)");
        await shot("pr-light");
        await page.evaluate(() =>
          window.bridge.setHostContext({ theme: "dark" }),
        );
        for (const width of [1024, 780, 392, 320]) {
          await page.setViewportSize({ width, height: 780 });
          assert.ok(
            await frame
              .locator("header")
              .evaluate((el) => el.scrollWidth <= el.clientWidth),
          );
          if (width === 392) await shot("pr-aux");
        }
        await ask.fill("切换更改页保留草稿");
        const header = frame.locator("main > header");
        const geometry = async () => {
          const r = await header.boundingBox();
          assert.ok(r);
          return { x: Math.round(r.x), width: Math.round(r.width) };
        };
        for (const width of [1340, 1024]) {
          await page.setViewportSize({ width, height: 780 });
          const before = await geometry();
          await frame
            .locator("header .switch")
            .getByRole("button", { name: /^更改/ })
            .click();
          await frame.locator(".cell.add").first().waitFor();
          assert.deepEqual(
            await geometry(),
            before,
            "切换摘要/更改不移动或缩窄标题栏",
          );
          assert.equal(await ask.inputValue(), "切换更改页保留草稿");
          if (width === 1024) {
            await frame.locator(".files").waitFor({ state: "visible" });
            const filesBox = await frame.locator(".files").boundingBox();
            const diffBox = await frame
              .locator(".rw-changes-body")
              .boundingBox();
            assert.ok(
              filesBox && diffBox && filesBox.x > diffBox.x,
              "中等宽度文件树应默认停靠在右侧",
            );
            const openFiles = frame.getByTitle("变更文件", { exact: true });
            await openFiles.click();
            await frame.locator(".files").waitFor({ state: "hidden" });
            await openFiles.click();
            await frame.locator(".files").waitFor({ state: "visible" });
            assert.deepEqual(
              await geometry(),
              before,
              "中等宽度文件导航停靠不挤正文标题栏",
            );
          }
          await frame
            .getByRole("button", { name: "摘要", exact: true })
            .click();
          await frame.locator(".overview").waitFor();
          assert.deepEqual(await geometry(), before);
        }
        await page.setViewportSize({ width: 1340, height: 780 });
        await ask.fill("");
        const input = frame.locator(".search input");
        await input.fill(mockPR.url);
        await input.press("Enter");
        await frame.getByRole("heading", { name: mockPR.title }).waitFor();
        await frame.getByText("1 项检查未通过").waitFor();
        await frame.getByTitle("合并", { exact: true }).waitFor();
        const previous = syncs,
          previousActivity = activities;
        await page.clock.fastForward(121000);
        await page.waitForTimeout(300);
        assert.ok(syncs > previous && activities > previousActivity);
        console.log("定时同步 PR 和检查状态通过");
        mergeBlocked = true;
        await frame.getByText("合并", { exact: true }).click();
        await menu.getByText("分支存在合并冲突").waitFor();
        assert.ok(
          await menu
            .getByRole("button", { name: "合并", exact: true })
            .isDisabled(),
        );
        assert.deepEqual(writes, []);
        await page.keyboard.press("Escape");
        mergeBlocked = false;
        await frame.getByText("合并", { exact: true }).click();
        await menu.getByText("Squash").waitFor();
        await shot("merge");
        await menu.getByText("合并方式").click();
        await menu.getByText("变基并合并").click();
        await menu.getByText("Rebase").waitFor();
        await menu.getByText("启用自动合并").click();
        await frame.getByText(/启用自动合并 · Rebase/).waitFor();
        await frame.getByText("确认启用", { exact: true }).waitFor();
        await frame.getByText("取消", { exact: true }).click();
        await frame.getByTitle("合并", { exact: true }).click();
        await menu.getByText("Rebase").waitFor();
        await menu.getByText("合并方式").click();
        await menu.getByText("压缩并合并").click();
        await menu.getByText("合并", { exact: true }).click();
        await frame
          .locator("[role=dialog]")
          .getByText(/Squash/)
          .waitFor();
        await frame.getByText("确认合并", { exact: true }).waitFor();
        const mergeDialog = frame.getByRole("dialog", {
          name: "确认合并 PR？",
        });
        assert.equal(
          await mergeDialog.evaluate((el) =>
            el.ownerDocument.activeElement.textContent.trim(),
          ),
          "取消",
        );
        await mergeDialog
          .getByRole("button", { name: "确认合并", exact: true })
          .focus();
        await page.keyboard.press("Tab");
        assert.equal(
          await mergeDialog.evaluate((el) =>
            el.ownerDocument.activeElement.getAttribute("aria-label"),
          ),
          "关闭对话框",
        );
        assert.equal(writes.length, 0);
        await frame.getByText("取消", { exact: true }).click();
        assert.equal(writes.length, 0);
        await frame.locator(".local-group").getByText("未提交变更", { exact: true }).click();
        await frame.locator(".cell.add").first().waitFor();
      } else {
        await frame.getByTitle("变更文件", { exact: true }).click();
        await frame
          .locator('.rw-changes[data-overlay="true"] .files')
          .waitFor({ state: "visible" });
        const auxMain = await frame.locator("main").boundingBox();
        const auxFiles = await frame.locator(".files").boundingBox();
        assert.ok(
          auxMain &&
            auxFiles &&
            auxFiles.x + auxFiles.width >= auxMain.x + auxMain.width - 2,
          "窄屏文件列表应从右侧悬浮展开",
        );
        await frame.locator(".file button").first().click();
        await frame.locator(".files").waitFor({ state: "hidden" });
        await frame.getByText("请把标题提取为可复用常量。").waitFor();
        await page.setViewportSize({ width: 320, height: 660 });
        assert.equal(
          await frame
            .locator("main")
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
          true,
        );
        await page.setViewportSize({ width: 392, height: 780 });
        await frame.getByText("附加", { exact: true }).click();
        await page.waitForFunction(() => !!window.attached);
        await frame.getByText("发送修改").click();
        await page.waitForFunction(() => !!window.sent);
        assert.match(
          await page.evaluate(() => window.sent.content[0].text),
          /请把标题/,
        );
        await page.evaluate(() =>
          window.bridge.setHostContext({ theme: "light" }),
        );
        await frame.locator("html[data-theme=light]").waitFor();
        await page.mouse.move(260, 335);
        await frame.locator("[role=status]").waitFor({ state: "hidden" });
        await shot("aux");
        await page.setViewportSize({ width: 1100, height: 780 });
        await frame.locator(".list-group .choices button").first().click();
        const ask = frame.locator(".ask textarea");
        await ask.fill("请解释失败原因");
        await ask.dispatchEvent("keydown", { key: "Enter", isComposing: true });
        assert.doesNotMatch(
          await page.evaluate(() => window.sent.content[0].text),
          /请解释失败原因/,
        );
        await ask.press("Enter");
        await page.waitForFunction(() =>
          window.sent.content[0].text.includes("请解释失败原因"),
        );
        assert.ok(
          (await page.evaluate(() => window.sent.content[0].text)).includes(
            mockPR.sha,
          ),
        );
        await frame.locator(".ask textarea:placeholder-shown").waitFor();
        await frame.getByLabel("发送目标").selectOption("new");
        await frame.getByTitle("审查", { exact: true }).click();
        await frame.getByText("开始审查", { exact: true }).click();
        await page.waitForFunction(
          () =>
            window.sent._meta?.["com.google.antigravity/message"]?.target ===
            "new",
        );
        assert.match(
          await page.evaluate(() => window.sent.content[0].text),
          /src\/主页\.ts/,
        );
      }
      assert.equal(
        await frame
          .locator("main")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
      );
      console.log(
        chat
          ? "侧栏通过 · 草稿恢复、附加、消息、浅色切换"
          : "全局页通过 · 行内批注、文件审阅、Prompt、历史、模拟 PR 与取消合并",
      );
    } catch (e) {
      await shot("error");
      console.log((await frame.locator("body").innerText()).slice(0, 500));
      throw e;
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await c.close();
}
