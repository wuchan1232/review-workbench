import test from "node:test";
import assert from "node:assert/strict";
import {
  isGeneratedOrTestFile,
  parseReviewFindings,
  parseSuggestions,
} from "../src/findings";

test("解析结构化 AI review-findings 并清理正文中代码块，异常 JSON 安全降级", () => {
  const md = [
    "整体逻辑合理，发现 1 处越界风险。",
    "```review-findings",
    JSON.stringify([
      {
        severity: "p1",
        path: "src/app.ts",
        side: "RIGHT",
        startLine: 10,
        line: 12,
        title: "缺少空值检查",
        body: "user 可能为 null",
        suggestion: "if (!user) return;",
      },
      { path: "", title: "invalid" },
    ]),
    "```",
  ].join("\n");

  const parsed = parseReviewFindings(md);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].severity, "P1");
  assert.equal(parsed.findings[0].startLine, 10);
  assert.equal(parsed.findings[0].line, 12);
  assert.equal(parsed.findings[0].suggestion, "if (!user) return;");
  assert.equal(parsed.cleanMarkdown, "整体逻辑合理，发现 1 处越界风险。");

  const broken = "分析如下\n```review-findings\n{not-json\n```";
  const fallback = parseReviewFindings(broken);
  assert.deepEqual(fallback.findings, []);
  assert.equal(fallback.cleanMarkdown, broken);
});

test("解析 GitHub suggestion 块并识别测试与生成文件", () => {
  const segs = parseSuggestions(
    "建议改为常量：\n```suggestion\nconst MAX = 10;\n```\n以上。",
  );
  assert.deepEqual(segs, [
    { kind: "markdown", text: "建议改为常量：" },
    { kind: "suggestion", code: "const MAX = 10;" },
    { kind: "markdown", text: "以上。" },
  ]);

  assert.equal(isGeneratedOrTestFile("package-lock.json"), true);
  assert.equal(isGeneratedOrTestFile("src/__tests__/foo.ts"), true);
  assert.equal(isGeneratedOrTestFile("tests/bar.test.mjs"), true);
  assert.equal(isGeneratedOrTestFile("src/components/ChangesView.tsx"), false);
});
