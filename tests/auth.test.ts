import test from "node:test";
import assert from "node:assert/strict";
import { identity, switchUser, codeFrom, checkViewer } from "../src/auth";
test("登录状态仅返回已验证账号，保留其他有效账号", async () => {
  const get = async () =>
    JSON.stringify([
      { login: "old", active: false, state: "error" },
      { login: "user", active: true, state: "success", token: "never" },
      { login: "other", active: false, state: "success" },
    ]);
  assert.deepEqual(await identity(get), {
    state: "connected",
    login: "user",
    users: ["user", "other"],
  });
  for (const [name, state, result] of [
    ["", "error", "signedOut"],
    ["x", "refresh_expired", "expired"],
    ["x", "timeout", "unavailable"],
  ]) {
    assert.equal(
      (
        await identity(async () =>
          JSON.stringify([{ login: name, active: true, state }]),
        )
      ).state,
      result,
    );
  }
});
test("仅允许切换到已授权账号，拒绝过期的操作身份", async () => {
  let name = "one";
  const run = async (args: string[]) => {
    if (args[1] === "switch") {
      assert.deepEqual(args, [
        "auth",
        "switch",
        "--hostname",
        "github.com",
        "--user",
        "two",
      ]);
      name = "two";
      return "";
    }
    return JSON.stringify(
      ["one", "two"].map((login) => ({
        login,
        active: name === login,
        state: "success",
      })),
    );
  };
  await assert.rejects(switchUser("--version", "one", run));
  await assert.rejects(switchUser("unknown", "one", run));
  await switchUser("two", "one", run);
  await assert.rejects(switchUser("two", "one", run));
  assert.throws(() => checkViewer("one", name));
  assert.throws(() => checkViewer("", ""));
});
test("仅识别 GitHub CLI 设备码，拒绝无关输出", () => {
  assert.equal(
    codeFrom("! First copy your one-time code: TEST-CODE\n"),
    "TEST-CODE",
  );
  assert.equal(
    codeFrom("! One-time code (TEST-CODE) copied to clipboard"),
    "TEST-CODE",
  );
  assert.equal(codeFrom("Login failed: TEST-CODE"), undefined);
});
