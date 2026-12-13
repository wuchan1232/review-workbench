import type { DiffHunk, Line } from "./types";

export function parseHunkHeader(line: string): DiffHunk | undefined {
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!m) return undefined;
  return {
    oldStart: +m[1],
    oldCount: m[2] === undefined ? 1 : +m[2],
    newStart: +m[3],
    newCount: m[4] === undefined ? 1 : +m[4],
  };
}

export function extractHunks(lines: Line[]): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  for (const row of lines) {
    if (row.kind !== "@") continue;
    const h = parseHunkHeader(row.text);
    if (h) hunks.push(h);
  }
  return hunks;
}

export function parseDiff(raw: string) {
  const lines: Line[] = [];
  let left = 0,
    right = 0,
    hunk = false;
  for (const row of raw.replace(/\r\n/g, "\n").split("\n")) {
    const parsed = parseHunkHeader(row);
    if (parsed) {
      left = parsed.oldStart;
      right = parsed.newStart;
      hunk = true;
      lines.push({ kind: "@", text: row });
      continue;
    }
    if (row.startsWith("diff --git ")) hunk = false;
    if (!hunk || !row) continue;
    const kind = row[0],
      text = row.slice(1);
    if (kind === "+") lines.push({ kind, text, right: right++ });
    if (kind === "-") lines.push({ kind, text, left: left++ });
    if (kind === " ") lines.push({ kind, text, left: left++, right: right++ });
    if (kind === "\\") lines.push({ kind, text });
  }
  return lines;
}

export function splitLines(lines: Line[]) {
  const rows: [Line | undefined, Line | undefined][] = [];
  for (let i = 0; i < lines.length; ) {
    const row = lines[i];
    if (row.kind === "-" || row.kind === "+") {
      const a: Line[] = [],
        b: Line[] = [];
      while (lines[i]?.kind === "-") a.push(lines[i++]);
      while (lines[i]?.kind === "+") b.push(lines[i++]);
      for (let j = 0; j < Math.max(a.length, b.length); j++)
        rows.push([a[j], b[j]]);
    } else {
      rows.push([row, row]);
      i++;
    }
  }
  return rows;
}
