import { fixture, client } from "./setup.mjs";
import { performance } from "node:perf_hooks";
const c = await client(fixture(), process.argv[2]);
const url = "https://github.com/octocat/Hello-World/pull/11903";
try {
  const rpc = async (name, args = {}) => {
    const r = await c.callTool(
      { name: "rw_" + name, arguments: args },
      undefined,
      { timeout: 90000 },
    );
    if (r.isError) throw Error(r.content[0].text);
    return r.structuredContent.value;
  };
  const staged = (await c.listTools()).tools.some(
    (t) => t.name === "rw_overview",
  );
  const start = performance.now();
  const account = await rpc("account");
  console.log(
    "account",
    Math.round(performance.now() - start),
    "ms",
    !!account.login,
  );
  let reuse;
  for (let i = 0; i < 2; i++) {
    const t = performance.now(),
      elapsed = () => Math.round(performance.now() - t);
    const args = staged ? { url, reuse } : { url, save: false };
    const base = await rpc(staged ? "overview" : "pr", args);
    reuse = base.session;
    const body = elapsed();
    let files, activity;
    const [v, info] = await Promise.all([
      (staged
        ? rpc("files", { session: base.session })
        : Promise.resolve(base)
      ).then((v) => {
        files = elapsed();
        return v;
      }),
      rpc("activity", { session: base.session }).then((v) => {
        activity = elapsed();
        return v;
      }),
    ]);
    console.log({
      staged,
      body,
      files,
      activity,
      total: elapsed(),
      count: v.files.length,
      checks: info.checks.length,
      warnings: info.warnings,
    });
  }
} finally {
  await c.close();
}
