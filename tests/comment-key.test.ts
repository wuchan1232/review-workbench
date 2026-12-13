import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
// @ts-ignore shared JavaScript test harness
import { fixture, client } from "./setup.mjs";
// @ts-ignore shared JavaScript test harness
import { testHost } from "./test-host.mjs";

test("上下文行批注：分栏镜像、撤销、定位、无需重载即可从汇总永久移除", async (t) => {
  const browser = await chromium
    .launch({ channel: "chrome", headless: true })
    .catch((e) => {
      if (!/not found|doesn't exist/i.test(String(e))) throw e;
      t.skip("未安装 Chrome，跳过浏览器用例");
    });
  if (!browser) return;
  t.after(() => browser.close());
  const f = fixture();
  writeFileSync(
    f.file,
    'export const title = "工作台"\r\nexport const count = 37\r\n',
  );
  const c = await client(f);
  t.after(() => c.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 780 },
  });
  page.setDefaultTimeout(8000);
  let session = "",
    saveKey = "",
    rmKey = "";
  await page.exposeFunction(
    "rpc",
    async ({
      name,
      arguments: args,
    }: {
      name: string;
      arguments: Record<string, any>;
    }) => {
      if (name === "rw_account")
        return {
          content: [],
          structuredContent: {
            value: { login: "", state: "signedOut", users: [], saved: [] },
          },
        };
      assert.ok(
        [
          "rw_local",
          "rw_init",
          "rw_diff",
          "rw_save",
          "rw_progress",
          "rw_log",
          "rw_preferences",
          "rw_local_chat_state",
        ].includes(name),
        name,
      );
      const r = await c.callTool({ name, arguments: args });
      if (name === "rw_local") session = r.structuredContent.value.session;
      if (name === "rw_save" && args.change.kind === "note")
        saveKey = r.structuredContent.value.key;
      if (name === "rw_save" && args.change.kind === "remove")
        rmKey = args.change.key;
      return r;
    },
  );
  await page.route("**/*", (r) =>
    r.request().url() === "https://host.invalid/"
      ? r.fulfill({
          contentType: "text/html",
          body: '<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
        })
      : r.abort(),
  );
  await page.goto("https://host.invalid/");
  await page.addScriptTag({ content: (await testHost()).outputFiles[0].text });
  const html = (await c.readResource({ uri: "ui://review-workbench/app.html" }))
    .contents[0].text;
  const entry = await c.callTool({
    name: "open_review_workbench",
    arguments: {},
  });
  await page.evaluate(
    ({ html, entry }) => (window as any).launch(html, entry, false),
    { html, entry },
  );
  const r = page.frameLocator("iframe");
  const firstCard = r.locator(".rw-file-card").first();
  await firstCard.locator(".cell.add").waitFor();
  assert.equal(await r.locator(".hunk .line-plus").count(), 0);
  assert.equal(await r.getByTitle("查看行内批注").count(), 0);
  await r.getByTitle("Split", { exact: true }).click();
  await firstCard.getByRole("button", { name: "在对照行 1添加批注" }).press("Enter");
  const input = firstCard.locator(".comment textarea");
  await input.fill("未保存批注");
  await input.press("Escape");
  assert.equal(await r.locator(".note").count(), 0);
  await firstCard.getByRole("button", { name: "在新行 1添加批注" }).press("Space");
  await input.fill("保留原文");
  await input.press("Control+Enter");
  await firstCard.locator(".note").click();
  await input.fill("更换旧文");
  await firstCard.getByText("取消", { exact: true }).click();
  assert.equal(await firstCard.locator(".note").textContent(), "保留原文");
  const saved = r.getByText("已保存", { exact: true });
  await saved.waitFor();
  const count = r.getByTitle("查看行内批注");
  await count.click();
  assert.equal(await r.locator(".drafts textarea").count(), 0);
  await r.locator(".drafts .item button.grow").click();
  await r.locator(".note:focus").waitFor();
  await count.click();
  await r.locator(".drafts").getByTitle("删除批注").click();
  await count.waitFor({ state: "hidden" });
  await saved.waitFor();
  assert.ok(saveKey && rmKey === saveKey);
  const v = await c.callTool({ name: "rw_progress", arguments: { session } });
  assert.deepEqual(v.structuredContent.value.notes, {});
});
