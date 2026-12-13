import test from "node:test";
import assert from "node:assert/strict";
import { local, reviewRefs } from "../src/git";
// @ts-ignore reusable JS fixture
import { fixture } from "./setup.mjs";

test("branch review compares a selected existing ref without checking it out", async () => {
  const t = fixture();
  t.git("branch", "other-base", "HEAD");
  const start = t.git("branch", "--show-current"),
    status = t.git("status", "--porcelain");
  assert.ok((await reviewRefs(t.dir)).includes("refs/heads/other-base"));
  assert.ok(
    (await local(t.dir, "branch", "", "refs/heads/main")).files.length > 0,
  );
  const identical = await local(t.dir, "branch", "", "refs/heads/other-base");
  assert.equal(identical.base, "other-base");
  assert.equal(identical.files.length, 0);
  await assert.rejects(() => local(t.dir, "branch", "", "--help"), /基准分支/);
  assert.equal(t.git("branch", "--show-current"), start);
  assert.equal(t.git("status", "--porcelain"), status);
});
