// Opt-in smoke test. Request and immediately cancel a code without displaying it.
import assert from "node:assert/strict";
import { fixture, client } from "./setup.mjs";
import { existsSync } from "node:fs";
const f = fixture(),
  c = await client(f, process.argv[2]);
try {
  async function call(name, args = {}) {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(!r.isError, "tool failed: " + name);
    return r.structuredContent;
  }
  const { key } = await call("open_review_workbench");
  const state = (await call("rw_account")).value.state;
  console.log("GitHub CLI", state);
  if (state === "signedOut") {
    const flow = async (action, id) =>
      (await call("rw_login", { key, action, id })).value;
    const { id } = await flow("begin");
    try {
      let ready = false;
      for (let i = 0; i < 25 && !ready; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const res = await flow("poll", id);
        assert.ok(res.state === "waiting");
        ready = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(res.code || "");
      }
      assert.ok(ready, "no device code");
    } finally {
      await flow("cancel", id);
    }
    assert.ok(!(await flow("poll", id)).code);
    assert.equal((await call("rw_account")).value.state, "signedOut");
    assert.ok(!existsSync(f.data + "/state.json"));
    console.log("MCP 设备授权申请和取消通过，未登录，未写入状态文件");
  } else assert.equal(state, "connected");
} finally {
  await c.close();
}
