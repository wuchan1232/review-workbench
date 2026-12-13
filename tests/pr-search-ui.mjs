import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { testHost } from "./test-host.mjs";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1320, height: 800 },
  });
  page.setDefaultTimeout(7000);
  const queries = [];
  const preferences = [];
  const hit = (n, title) => ({
    url: "https://github.com/example/project/pull/" + n,
    title,
    author: "demo",
    time: "2026-12-12T12:00:00Z",
  });
  const cached = hit(1, "Local hotfix");
  let finishOld,
    failPage = true;
  const oldPage = new Promise((resolve) => {
    finishOld = resolve;
  });
  const result = (value) => ({ content: [], structuredContent: { value } });
  await page.route("**/*", (r) =>
    r.request().url() === "https://host.invalid/"
      ? r.fulfill({
          contentType: "text/html",
          body: '<style>body{margin:0}iframe{border:0;height:100vh;width:100vw}</style><iframe sandbox="allow-scripts"></iframe>',
        })
      : r.abort(),
  );
  await page.goto("https://host.invalid/");
  await page.exposeFunction("rpc", async ({ name, arguments: a }) => {
    switch (name) {
      case "rw_init":
        return result({ repos: [], last: "", saved: [] });
      case "rw_account":
        return result({
          state: "connected",
          login: "tester",
          users: ["tester"],
          saved: [],
          recent: [],
        });
      case "rw_dashboard":
        return result({
          login: "tester",
          repos: [],
          repo: "",
          mine: [cached],
          warnings: [],
        });
      case "rw_preferences":
        preferences.push(a);
        return result(a);
      case "rw_pr_search":
        assert.equal(a.viewer, "tester");
        assert.equal(a.key, "00000000-0000-4000-8000-000000000001");
        queries.push([a.query, a.page]);
        if (a.query === "older") return result(await oldPage);
        if (a.query === "hotfix" && a.page === 1)
          return result({ rows: [cached, hit(21, "Remote hotfix")], next: 2 });
        if (a.query === "hotfix" && failPage) {
          failPage = false;
          return {
            isError: true,
            content: [{ type: "text", text: "offline fixture" }],
          };
        }
        return result({ rows: [hit(22, "Second page")], incomplete: true });
      default:
        return result({});
    }
  });
  await page.exposeFunction("launchURL", () => ({}));
  await page.addScriptTag({ content: (await testHost()).outputFiles[0].text });
  await page.evaluate(
    (html) =>
      window.launch(
        html,
        {
          content: [],
          structuredContent: { key: "00000000-0000-4000-8000-000000000001" },
        },
        false,
      ),
    await readFile(join(process.argv[2] || ".", "dist/app.html"), "utf8"),
  );
  const r = page.frameLocator("iframe");
  await r.getByRole("button", { name: /Local hotfix/ }).waitFor();
  const mine=r.locator('[data-group="mine"] .section-title');
  const requested=r.locator('[data-group="requested"] .section-title');
  await requested.dragTo(mine, { targetPosition: {x: 25, y: 4} });
  assert.deepEqual(await r.locator('[data-group]').evaluateAll(rows => rows.map(el => el.getAttribute("data-group"))), ["requested", "mine", "team"]);
  for(let i=0;i<20&&!preferences.length;i++) await new Promise(resolve=>setTimeout(resolve,50));
  assert(preferences[0].sectionOrder.indexOf("requested") < preferences[0].sectionOrder.indexOf("mine"));
  const input = r.getByRole("textbox", { name: /GitHub PR/ });
  await input.fill("older");
  for (let i = 0; i < 35 && !queries.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 70));
  assert.deepEqual(queries[0], ["older", 1]);
  await input.fill("hotfix");
  await r.getByRole("button", { name: /Remote hotfix/ }).waitFor();
  assert.equal(
    await r.getByRole("button", { name: /Local hotfix/ }).count(),
    1,
  );
  finishOld({ rows: [hit(99, "Stale search result")] });
  await r.getByRole("button", { name: "显示更多", exact: true }).click();
  await r.getByText(/offline fixture/).waitFor();
  await r.getByRole("button", { name: "重试 GitHub 搜索" }).click();
  await r.getByRole("button", { name: /Second page/ }).waitFor();
  await r.getByText(/只返回了部分结果/).waitFor();
  assert.equal(await r.getByText("Stale search result").count(), 0);
  await input.fill("example/project#21");
  await r.getByRole("button", { name: /example\/project#21/ }).waitFor();
  assert.deepEqual(queries, [
    ["older", 1],
    ["hotfix", 1],
    ["hotfix", 2],
    ["hotfix", 2],
  ]);
  console.log(
    "PR search: cache, latest query isolation, pagination, retry, partial result and direct link passed",
  );
} finally {
  await browser.close();
}
