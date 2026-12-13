import test from "node:test";
import assert from "node:assert/strict";
import { computeWordDiff, pairDiffWordHighlights } from "../src/word-diff";
import { parseDiff } from "../src/diff";

test("词级差异高亮精确标记单行中变更的词元并跳过超长或无关行", () => {
  const res = computeWordDiff(
    "const total = count + 1;",
    "const total = count + 2;",
  );
  assert.ok(res);
  assert.deepEqual(
    res.oldParts.filter((p) => p.changed).map((p) => p.text),
    ["1"],
  );
  assert.deepEqual(
    res.newParts.filter((p) => p.changed).map((p) => p.text),
    ["2"],
  );

  // Identical or completely unrelated long lines return null to avoid visual noise.
  assert.equal(computeWordDiff("same", "same"), null);
  assert.equal(
    computeWordDiff("x".repeat(1600), "y".repeat(1600)),
    null,
  );
  assert.equal(
    computeWordDiff("completely_old_identifier_abc", "totally_new_symbol_xyz"),
    null,
  );
});

test("成对增删块自动匹配词级高亮映射", () => {
  const lines = parseDiff(
    "@@ -1,3 +1,3 @@\n keep\n-return foo(oldArg);\n+return foo(newArg);\n",
  );
  const map = pairDiffWordHighlights(lines);
  assert.equal(map.size, 2);
  assert.deepEqual(
    map.get(lines[2])?.filter((p) => p.changed).map((p) => p.text),
    ["oldArg"],
  );
  assert.deepEqual(
    map.get(lines[3])?.filter((p) => p.changed).map((p) => p.text),
    ["newArg"],
  );
});
