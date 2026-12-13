import type { FileChange, Line, Note, Progress, Pull } from "./types";

export type InlineTarget = Pick<Note, "file" | "line" | "side">;
export const revisionKey = (pr: Pull) => pr.sha + ":" + pr.baseSha;
export const isReview = (op: string) =>
  ["COMMENT", "REQUEST_CHANGES", "APPROVE"].includes(op);

// The batch is local. Legacy or unmarked notes are private, not implicitly
// included in a GitHub review. A change of either revision resets membership.
export function selectReview(
  p: Progress,
  v: { pr?: Pull; files: FileChange[] },
  op: string,
  target?: InlineTarget,
) {
  const batch = isReview(op);
  const body =
    op === "discussion" ? p.text.discussion : batch ? p.text.review : "";
  const notes: Note[] = [];
  if ((batch || op === "inline") && v.pr) {
    const stamps = new Map(v.files.map((f) => [f.id, f.stamp]));
    for (const n of Object.values(p.notes)) {
      if (stamps.get(n.file) !== n.stamp || !n.body.trim()) continue;
      if (
        batch
          ? n.reviewFor === revisionKey(v.pr)
          : target &&
            target.file === n.file &&
            target.side === n.side &&
            target.line === n.line
      )
        notes.push(n);
    }
  }
  return { notes, body: body || "" };
}

export async function verifyReviewAnchors(
  notes: Note[],
  files: FileChange[],
  diff: (f: FileChange) => Promise<{ lines: Line[] }>,
) {
  const groups = new Map<string, Note[]>();
  for (const note of notes) {
    const group = groups.get(note.file) || [];
    group.push(note);
    groups.set(note.file, group);
  }
  const problem = "行内批注与当前差异不匹配，请刷新后核对。";
  for (const [id, group] of groups) {
    const f = files.find((f) => f.id === id);
    if (!f || f.binary) throw Error(problem);
    const byLine = new Map<string, string>();
    for (const row of (await diff(f)).lines) {
      if (row.kind === "-" && row.left)
        byLine.set("LEFT" + row.left, row.text.slice(0, 500));
      if ((row.kind === "+" || row.kind === " ") && row.right)
        byLine.set("RIGHT" + row.right, row.text.slice(0, 500));
    }
    if (
      group.some(
        (n) =>
          n.path !== f.path ||
          n.stamp !== f.stamp ||
          byLine.get(n.side + n.line) !== n.code ||
          (n.startLine !== undefined &&
            (!Number.isSafeInteger(n.startLine) ||
              n.startLine < 1 ||
              n.startLine >= n.line ||
              !byLine.has((n.startSide || n.side) + n.startLine))),
      )
    )
      throw Error(problem);
  }
}
