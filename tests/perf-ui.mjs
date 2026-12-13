// Run with tsx. Real PR requests, only the list is limited to a single public PR.
import { chromium } from "playwright-core";
import { fixture, client } from "./setup.mjs";
import { testHost } from "./test-host.mjs";
import { request, summary } from "../src/github.ts";
import { join } from "node:path";
const f = fixture();
const c = await client({ ...f, parent: join(f.dir, "src") }, process.argv[2]);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const html = (await c.readResource({ uri: "ui://review-workbench/app.html" }))
    .contents[0].text;
  const entry = await c.callTool({
    name: "open_review_workbench",
    arguments: {},
  });
  const next = entry.structuredContent.version !== "0.3.1";
  const page = await browser.newPage({
    viewport: { width: 1024, height: 654 },
  });
  const p = await request("repos/octocat/Hello-World/pulls/11903", false);
  const row = summary(p, next);
  const version = entry.structuredContent.version;
  console.log("version", version, "preview", !!row.preview?.body);
  await page.exposeFunction("rpc", async ({ name, arguments: args }) => {
    if (name === "rw_dashboard")
      return {
        structuredContent: {
          value: {
            login: args.user,
            repos: [],
            mine: [row],
            team: [],
            requested: [],
            warnings: [],
            repo: "",
          },
        },
        content: [],
      };
    if (
      ![
        "rw_init",
        "rw_account",
        "rw_pr",
        "rw_overview",
        "rw_files",
        "rw_activity",
        "rw_progress",
        "rw_chat_state",
      ].includes(name)
    )
      throw Error(name);
    const t = performance.now();
    const res = await c.callTool({ name, arguments: args });
    console.log(name, Math.round(performance.now() - t));
    if (res.isError) throw Error("Failed " + name);
    return res;
  });
  await page.route("https://host.invalid/", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Test Host</title>",
    }),
  );
  await page.goto("https://host.invalid/");
  await page.setContent(
    '<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
  );
  await page.addScriptTag({ content: (await testHost()).outputFiles[0].text });
  await page.evaluate(
    ([html, entry]) => window.launch(html, entry, false),
    [html, entry],
  );
  const frame = page.frameLocator("iframe");
  const btn = frame.locator(".list-group .choices button").first();
  await btn.waitFor();
  for (let i = 0; i < 2; i++) {
    await btn.evaluate((el) =>
      el.addEventListener(
        "click",
        () => {
          const t = performance.now(),
            time = {};
          window.timing = time;
          function measure() {
            const dt = Math.round(performance.now() - t);
            const has = (s) => document.querySelector(s);
            if (has(".choices .selected") && has("main h1"))
              time.selected ??= dt;
            if (has("article .prose")) time.body ??= dt;
            if (
              has("main footer") &&
              has("main .checks summary") &&
              !has("main .checks summary").textContent.includes("加载中") &&
              !has("article .skeleton")
            )
              time.complete = dt;
            else if (dt < 60000) requestAnimationFrame(measure);
          }
          requestAnimationFrame(measure);
        },
        { once: true },
      ),
    );
    await btn.click();
    const time = await btn.evaluate(async () => {
      for (let i = 0; i < 600; i++) {
        if (window.timing?.complete !== undefined) return window.timing;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("UI timeout");
    });
    console.log(i ? "reopen" : "first", time);
  }
} finally {
  await browser.close();
  await c.close();
}
