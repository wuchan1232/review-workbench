import type { ReviewFinding } from "./types";

const SEVERITIES = new Set(["P0", "P1", "P2", "P3"]);

function normalizeFinding(raw: unknown, index: number): ReviewFinding | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const path = typeof r.path === "string" ? r.path.trim() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  const body = typeof r.body === "string" ? r.body.trim() : "";
  const line = Number(r.line);
  if (!path || !title || !Number.isSafeInteger(line) || line < 1) return null;
  const severityRaw =
    typeof r.severity === "string" ? r.severity.trim().toUpperCase() : "P2";
  const severity = SEVERITIES.has(severityRaw)
    ? (severityRaw as ReviewFinding["severity"])
    : "P2";
  const side = r.side === "LEFT" ? "LEFT" : "RIGHT";
  const startLineNum = Number(r.startLine);
  const startLine =
    Number.isSafeInteger(startLineNum) && startLineNum >= 1 && startLineNum < line
      ? startLineNum
      : undefined;
  const suggestion =
    typeof r.suggestion === "string" && r.suggestion.trim()
      ? r.suggestion.replace(/\r\n/g, "\n")
      : undefined;
  const id =
    typeof r.id === "string" && r.id.trim()
      ? r.id.trim().slice(0, 64)
      : `finding-${index}-${path}-${side}-${line}`;
  return {
    id,
    severity,
    path,
    side,
    ...(startLine ? { startLine } : {}),
    line,
    title: title.slice(0, 200),
    body: (body || title).slice(0, 4000),
    ...(suggestion ? { suggestion: suggestion.slice(0, 8000) } : {}),
  };
}

export function parseReviewFindings(markdown: string): {
  findings: ReviewFinding[];
  cleanMarkdown: string;
} {
  const blockRe = /```review-findings[ \t]*\r?\n([\s\S]*?)```/g;
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();
  let cleanMarkdown = markdown;
  let parsedAny = false;

  for (const match of markdown.matchAll(blockRe)) {
    try {
      const parsed = JSON.parse(match[1]);
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.findings)
          ? parsed.findings
          : null;
      if (!items) continue;
      parsedAny = true;
      for (let i = 0; i < items.length; i++) {
        const item = normalizeFinding(items[i], findings.length + i);
        if (!item) continue;
        const dedup = `${item.path}\0${item.side}\0${item.line}\0${item.title}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        findings.push(item);
      }
    } catch {
      // Malformed JSON degrades gracefully and preserves original markdown.
    }
  }

  if (parsedAny) {
    cleanMarkdown = markdown
      .replace(blockRe, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return { findings, cleanMarkdown };
}

export type CommentSegment =
  | { kind: "markdown"; text: string }
  | { kind: "suggestion"; code: string };

export function parseSuggestions(markdown: string): CommentSegment[] {
  const re = /```suggestion[^\r\n]*\r?\n([\s\S]*?)```/g;
  const segments: CommentSegment[] = [];
  let cursor = 0;
  for (const match of markdown.matchAll(re)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      const text = markdown.slice(cursor, start).trim();
      if (text) segments.push({ kind: "markdown", text });
    }
    const rawCode = match[1].replace(/\r\n/g, "\n");
    const code = rawCode.endsWith("\n") ? rawCode.slice(0, -1) : rawCode;
    segments.push({ kind: "suggestion", code });
    cursor = start + match[0].length;
  }
  if (cursor < markdown.length) {
    const tail = markdown.slice(cursor).trim();
    if (tail) segments.push({ kind: "markdown", text: tail });
  }
  return segments.length ? segments : [{ kind: "markdown", text: markdown }];
}

const GENERATED_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "poetry.lock",
  "gemfile.lock",
  "composer.lock",
  "go.sum",
]);

export function isGeneratedOrTestFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const base = normalized.split("/").at(-1) || normalized;
  if (GENERATED_NAMES.has(base)) return true;
  if (
    /(?:^|\/)(?:dist|build|coverage|vendor|__snapshots__|\.snapshots)\//.test(
      normalized,
    )
  )
    return true;
  if (
    /\.(?:min\.js|min\.css|map|snap|lock|generated\.[a-z]+|pb\.go|g\.dart)$/.test(
      base,
    )
  )
    return true;
  if (
    /(?:^|\/)(?:test|tests|__tests__|spec|specs)\//.test(normalized) ||
    /\.(?:test|spec)\.[a-z0-9]+$/.test(base) ||
    /(?:_test\.go|_test\.py|^test_.*\.py)$/.test(base)
  )
    return true;
  return false;
}
