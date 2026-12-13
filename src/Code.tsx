import {
  useState,
  useEffect,
  useMemo,
  useRef,
  memo,
  type ReactNode,
} from "react";
import hl from "highlight.js/lib/core";
import ts from "highlight.js/lib/languages/typescript";
import py from "highlight.js/lib/languages/python";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import rust from "highlight.js/lib/languages/rust";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import sh from "highlight.js/lib/languages/bash";
import yaml from "highlight.js/lib/languages/yaml";
import {
  Plus,
  Check,
  Trash2,
  ChevronUp,
  ChevronDown,
  Code2,
} from "lucide-react";
import { parseHunkHeader, splitLines } from "./diff";
import { pairDiffWordHighlights, type DiffPart } from "./word-diff";
import {
  remoteRows,
  type RemoteComment,
} from "./remote-review";
import "./remote-review.css";
import { InlineThread } from "./components/InlineThread";
import { FindingCard, RichCommentBody } from "./components/FindingCard";
import type { Line, Note, FileChange, ReviewFinding } from "./types";

export const noteAnchor = (n: Note) =>
  ["note", n.file, n.stamp, n.side, n.line].join("-");
export const lineLabel = (n: Pick<Note, "side" | "line" | "startLine">) =>
  (n.side === "LEFT" ? "旧行 " : "新行 ") +
  (n.startLine && n.startLine < n.line ? n.startLine + "–" + n.line : n.line);

for (const [k, v] of Object.entries({
  ts,
  py,
  json,
  css,
  xml,
  rust,
  go,
  java,
  cpp,
  sh,
  yaml,
}))
  hl.registerLanguage(k, v);
const aliases: Record<string, string> = {
  js: "ts",
  jsx: "ts",
  tsx: "ts",
  mjs: "ts",
  cjs: "ts",
  html: "xml",
  vue: "xml",
  c: "cpp",
  h: "cpp",
  yml: "yaml",
  rs: "rust",
  scss: "css",
};

const Syntax = memo(function Syntax({
  lang,
  text,
  parts,
  kind,
}: {
  lang: string;
  text: string;
  parts?: DiffPart[];
  kind?: Line["kind"];
}) {
  if (parts?.length && (kind === "+" || kind === "-")) {
    const cls = kind === "+" ? "wd-add" : "wd-del";
    return (
      <span>
        {parts.map((p, idx) =>
          p.changed ? (
            <mark key={idx} className={cls}>
              {p.text}
            </mark>
          ) : (
            <SyntaxPiece key={idx} lang={lang} text={p.text} />
          ),
        )}
      </span>
    );
  }
  return <SyntaxPiece lang={lang} text={text} />;
});

const SyntaxPiece = memo(function SyntaxPiece({
  lang,
  text,
}: {
  lang: string;
  text: string;
}) {
  if (!hl.getLanguage(lang) || text.length > 2000) return <>{text}</>;
  // Only highlight.js output is HTML. Source lines are escaped by the highlighter.
  return (
    <span
      dangerouslySetInnerHTML={{
        __html: hl.highlight(text, { language: lang, ignoreIllegals: true })
          .value,
      }}
    />
  );
});

type RenderRow =
  | {
      type: "pair";
      left?: Line;
      right?: Line;
      expanded?: boolean;
    }
  | {
      type: "separator";
      hunkText?: string;
      gapStart: number;
      gapEnd: number;
      oldOffset: number;
      isBottom?: boolean;
    };

function buildDisplayRows(
  lines: Line[],
  split: boolean,
  extraLines: Map<number, string>,
  totalLines: number | undefined,
  canExpand: boolean,
): RenderRow[] {
  // Group raw lines by hunk header so we can compute gaps and splice expanded context rows.
  type HunkGroup = {
    headerText?: string;
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    body: Line[];
  };
  const groups: HunkGroup[] = [];
  let cur: HunkGroup | null = null;
  for (const l of lines) {
    if (l.kind === "@") {
      const h = parseHunkHeader(l.text);
      cur = {
        headerText: l.text,
        oldStart: h?.oldStart ?? 1,
        oldCount: h?.oldCount ?? 0,
        newStart: h?.newStart ?? 1,
        newCount: h?.newCount ?? 0,
        body: [],
      };
      groups.push(cur);
    } else {
      if (!cur) {
        cur = { oldStart: 1, oldCount: 0, newStart: 1, newCount: 0, body: [] };
        groups.push(cur);
      }
      cur.body.push(l);
    }
  }
  const out: RenderRow[] = [];
  const pushContextSlice = (
    startLine: number,
    endLine: number,
    oldOffset: number,
  ): { firstMissing: number; lastMissing: number; remaining: number } => {
    let firstMissing = 0,
      lastMissing = 0,
      remaining = 0;
    const batch: Line[] = [];
    const flushBatch = () => {
      if (!batch.length) return;
      for (const l of batch) {
        out.push({ type: "pair", left: l, right: l, expanded: true });
      }
      batch.length = 0;
    };
    for (let n = startLine; n <= endLine; n++) {
      const text = extraLines.get(n);
      if (text !== undefined) {
        batch.push({
          kind: " ",
          text,
          left: Math.max(1, n + oldOffset),
          right: n,
        });
      } else {
        flushBatch();
        if (!firstMissing) firstMissing = n;
        lastMissing = n;
        remaining++;
      }
    }
    flushBatch();
    return { firstMissing, lastMissing, remaining };
  };

  let prevNewEnd = 0;
  let prevOldEnd = 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const oldOffset = g.oldStart - g.newStart;
    const gapStart = prevNewEnd + 1;
    const gapEnd = g.newStart - 1;
    if (g.headerText && gapEnd >= gapStart) {
      // Split gap into already-expanded rows and remaining unexpanded middle separator
      // Find contiguous expanded from top and from bottom of gap
      let s = gapStart;
      while (s <= gapEnd && extraLines.has(s)) {
        out.push({
          type: "pair",
          left: {
            kind: " ",
            text: extraLines.get(s)!,
            left: Math.max(1, s + (i === 0 ? oldOffset : prevOldEnd - prevNewEnd)),
            right: s,
          },
          right: {
            kind: " ",
            text: extraLines.get(s)!,
            left: Math.max(1, s + (i === 0 ? oldOffset : prevOldEnd - prevNewEnd)),
            right: s,
          },
          expanded: true,
        });
        s++;
      }
      let e = gapEnd;
      const tailExpanded: Line[] = [];
      while (e >= s && extraLines.has(e)) {
        const text = extraLines.get(e)!;
        tailExpanded.unshift({
          kind: " ",
          text,
          left: Math.max(1, e + oldOffset),
          right: e,
        });
        e--;
      }
      if (e >= s) {
        out.push({
          type: "separator",
          hunkText: g.headerText,
          gapStart: s,
          gapEnd: e,
          oldOffset,
        });
      } else if (i > 0) {
        // Gap fully expanded; no separator needed
      }
      for (const l of tailExpanded) {
        out.push({ type: "pair", left: l, right: l, expanded: true });
      }
    } else if (g.headerText) {
      out.push({
        type: "separator",
        hunkText: g.headerText,
        gapStart: 0,
        gapEnd: -1,
        oldOffset,
      });
    }

    const pairs = split
      ? splitLines(g.body)
      : g.body.map((l): [Line | undefined, Line | undefined] => [l, undefined]);
    for (const [l, r] of pairs) {
      if (l?.kind === "\\") continue;
      out.push({ type: "pair", left: l, right: r });
    }
    const lastRight = [...g.body].reverse().find((x) => x.right !== undefined)?.right;
    const lastLeft = [...g.body].reverse().find((x) => x.left !== undefined)?.left;
    prevNewEnd = lastRight ?? g.newStart + Math.max(0, g.newCount - 1);
    prevOldEnd = lastLeft ?? g.oldStart + Math.max(0, g.oldCount - 1);
  }

  if (canExpand && groups.length > 0 && prevNewEnd > 0) {
    const maxKnown = totalLines ?? prevNewEnd + 200;
    if (prevNewEnd < maxKnown) {
      let s = prevNewEnd + 1;
      const tailOffset = prevOldEnd - prevNewEnd;
      while (s <= maxKnown && extraLines.has(s)) {
        const line: Line = {
          kind: " ",
          text: extraLines.get(s)!,
          left: Math.max(1, s + tailOffset),
          right: s,
        };
        out.push({ type: "pair", left: line, right: line, expanded: true });
        s++;
      }
      if (!totalLines || s <= totalLines) {
        out.push({
          type: "separator",
          gapStart: s,
          gapEnd: totalLines ?? s + 19,
          oldOffset: tailOffset,
          isBottom: true,
        });
      }
    }
  }

  void pushContextSlice;
  return out;
}

type Props = {
  file: FileChange;
  review?: {
    revision: string;
    count: number;
    preview: (n: Note) => void;
    open: () => void;
    viewer?: string;
    session: string;
    replied: () => Promise<void>;
  };
  remote?: RemoteComment[];
  findings?: ReviewFinding[];
  revision?: string;
  lines: Line[];
  split: boolean;
  wrap?: boolean;
  wordDiff?: boolean;
  notes: Note[];
  change: (n: Note) => void;
  extraLines?: Map<number, string>;
  totalLines?: number;
  onExpandLines?: (startLine: number, endLine: number) => Promise<void>;
  expanding?: boolean;
  findQuery?: string;
  activeFindRow?: number;
  renderMarkdown?: (md: string) => ReactNode;
  onAskChat?: (prompt: string) => void;
  onFixFinding?: (f: ReviewFinding) => void;
  onConvertFinding?: (f: ReviewFinding) => void;
  onDismissFinding?: (id: string) => void;
};

export function Code({
  file,
  lines,
  split,
  wrap = true,
  wordDiff = true,
  notes,
  change,
  remote,
  findings,
  revision,
  review,
  extraLines = new Map(),
  totalLines,
  onExpandLines,
  expanding = false,
  findQuery = "",
  activeFindRow = -1,
  renderMarkdown = (s) => <>{s}</>,
  onAskChat,
  onFixFinding,
  onConvertFinding,
  onDismissFinding,
}: Props) {
  const threads = useMemo(
    () => remoteRows(remote || [], file.path, revision || "", lines),
    [remote, file.path, revision, lines],
  );
  const findingMap = useMemo(() => {
    const map = new Map<Line, ReviewFinding[]>();
    if (!findings?.length) return map;
    for (const f of findings) {
      if (f.path !== file.path) continue;
      const target = lines.find((l) =>
        f.side === "LEFT" ? l.left === f.line : l.right === f.line,
      );
      if (target) {
        const list = map.get(target) || [];
        list.push(f);
        map.set(target, list);
      }
    }
    return map;
  }, [findings, file.path, lines]);

  const wordParts = useMemo(
    () => (wordDiff ? pairDiffWordHighlights(lines) : new Map<Line, DiffPart[]>()),
    [lines, wordDiff],
  );

  const [active, edit] = useState<Note>();
  const [previewMode, setPreviewMode] = useState(false);
  const [rangeAnchor, setRangeAnchor] = useState<{
    side: Note["side"];
    line: number;
  }>();
  const origin = useRef<string>("");
  const ext = file.path.split(".").at(-1)!.toLowerCase(),
    lang = Object.hasOwn(aliases, ext) ? aliases[ext] : ext;

  const patchLineSet = useMemo(() => {
    const set = new Set<string>();
    for (const row of lines) {
      if (row.kind === "-" && row.left) set.add("LEFT" + row.left);
      if ((row.kind === "+" || row.kind === " ") && row.right)
        set.add("RIGHT" + row.right);
    }
    return set;
  }, [lines]);

  const rows = useMemo(
    () =>
      buildDisplayRows(
        lines,
        split,
        extraLines,
        totalLines,
        !!onExpandLines && !file.binary && file.status !== "D",
      ),
    [lines, split, extraLines, totalLines, onExpandLines, file.binary, file.status],
  );

  const same = (n: Note, k: Note) => k.side === n.side && k.line === n.line;

  function anchor(row?: Line): Note | undefined {
    if (!row || !["+", "-", " "].includes(row.kind)) return;
    // Context lines comment on the new side, even from the left split pane.
    const line = row.kind === "-" ? row.left : row.right;
    if (!line || line < 1) return;
    return {
      side: row.kind === "-" ? "LEFT" : "RIGHT",
      line,
      body: "",
      code: row.text.slice(0, 500),
      stage: file.stage,
      path: file.path,
      file: file.id,
      stamp: file.stamp,
    };
  }

  function collectRangeCode(
    side: Note["side"],
    startLine: number,
    endLine: number,
  ): string {
    const picked: string[] = [];
    for (const r of lines) {
      const num = side === "LEFT" ? r.left : r.right;
      if (num && num >= startLine && num <= endLine) {
        if (side === "LEFT" && r.kind === "+") continue;
        if (side === "RIGHT" && r.kind === "-") continue;
        picked.push(r.text);
      }
    }
    return picked.join("\n").slice(0, 900);
  }

  function begin(n: Note, mirror = false, shift = false) {
    origin.current = noteAnchor(n) + (mirror ? "-mirror" : "-plus");
    setPreviewMode(false);
    if (shift && rangeAnchor && rangeAnchor.side === n.side && rangeAnchor.line !== n.line) {
      const startLine = Math.min(rangeAnchor.line, n.line);
      const endLine = Math.max(rangeAnchor.line, n.line);
      const existing = notes.find(
        (x) => x.side === n.side && x.line === endLine,
      );
      const endRow = lines.find((l) =>
        n.side === "LEFT" ? l.left === endLine : l.right === endLine,
      );
      const targetNote: Note = existing
        ? { ...existing, startLine, startSide: n.side }
        : {
            ...n,
            line: endLine,
            startLine,
            startSide: n.side,
            code: (endRow?.text ?? n.code).slice(0, 500),
          };
      edit(targetNote);
      return;
    }
    setRangeAnchor({ side: n.side, line: n.line });
    if (!active || !same(active, n)) edit(notes.find((x) => same(n, x)) || n);
    else document.getElementById(noteAnchor(n) + "-editor")?.focus();
  }

  function close(n: Note) {
    edit(undefined);
    setRangeAnchor(undefined);
    setPreviewMode(false);
    (
      document.getElementById(origin.current) ??
      document.getElementById(noteAnchor(n) + "-plus")
    )?.focus({ preventScroll: true });
  }

  const activeEmptyNew =
    !!active && !notes.some((x) => same(x, active) && x.body.trim().length > 0);
  useEffect(() => {
    if (!activeEmptyNew) return;
    const outside = (e: globalThis.PointerEvent) => {
      const target = e.target;
      if (
        !(target instanceof Element) ||
        !target.closest(".comment, .cell, .line-plus")
      ) {
        edit(undefined);
        setRangeAnchor(undefined);
        setPreviewMode(false);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [activeEmptyNew]);

  const normalizedQuery = findQuery.trim().toLowerCase();

  function isLineInSelection(n?: Note) {
    if (!n || !active || active.side !== n.side) return false;
    const s = active.startLine && active.startLine < active.line ? active.startLine : active.line;
    return n.line >= s && n.line <= active.line;
  }

  function cell(l?: Line, right = false, rowIndex = -1, expanded = false) {
    if (!l) return <div className="cell void" />;
    const n = anchor(l),
      kind = l.kind === "+" ? "add" : l.kind === "-" ? "del" : "",
      selected = !!(n && active && same(active, n)),
      inRange = isLineInSelection(n),
      mirror = split && !right && l.kind === " ";
    const isHit =
      normalizedQuery.length > 0 &&
      l.text.toLowerCase().includes(normalizedQuery);
    const isActiveHit = isHit && rowIndex === activeFindRow;
    return (
      <div
        className={
          "cell " +
          kind +
          (expanded ? " ctx-expanded" : "") +
          (selected ? " selected-line" : inRange ? " range-selected" : "") +
          (isActiveHit ? " find-hit-active" : isHit ? " find-hit" : "")
        }
        onClick={(e) => {
          if (n && !window.getSelection()?.toString())
            begin(n, mirror, e.shiftKey);
        }}
      >
        {(!split || !right) && <span className="num">{l.left}</span>}
        {(!split || right) && <span className="num">{l.right}</span>}
        <i>
          {n && (
            <>
              <b>{l.kind}</b>
              <button
                id={noteAnchor(n) + (mirror ? "-mirror" : "-plus")}
                className="line-plus"
                aria-label={
                  mirror
                    ? "在对照行 " + l.left + "添加批注"
                    : "在" + lineLabel(n) + "添加批注"
                }
                aria-expanded={selected}
                title="添加行内批注（按住 Shift 点击另一行可选中多行）"
                onClick={(e) => {
                  e.stopPropagation();
                  begin(n, mirror, e.shiftKey);
                }}
              >
                <Plus />
              </button>
            </>
          )}
        </i>
        <code>
          <Syntax
            text={l.text}
            lang={lang}
            parts={wordParts.get(l)}
            kind={l.kind}
          />
        </code>
      </div>
    );
  }

  function editor(n: Note) {
    const savedNote = notes.find((x) => same(n, x)),
      editing = active && same(active, n);
    if (!editing && !savedNote) return null;
    const currentNote: Note = savedNote
      ? {
          ...savedNote,
          ...(editing && active.startLine && active.startLine < active.line
            ? { startLine: active.startLine, startSide: active.startSide || active.side }
            : {}),
        }
      : active!;
    const cancel = () => {
      if (active && active.body !== (savedNote?.body || "")) change(active);
      close(n);
    };
    const canSave = !!savedNote?.body.trim();
    const staged = !!review && savedNote?.reviewFor === review.revision;
    const inPatch =
      patchLineSet.has(currentNote.side + currentNote.line) &&
      (!currentNote.startLine ||
        patchLineSet.has(
          (currentNote.startSide || currentNote.side) + currentNote.startLine,
        ));
    function saveDraft(batch: boolean) {
      if (!savedNote || !canSave) return;
      const reviewFor = batch ? review?.revision : undefined;
      if (
        reviewFor !== savedNote.reviewFor ||
        currentNote.startLine !== savedNote.startLine
      ) {
        change({
          ...savedNote,
          ...(currentNote.startLine
            ? {
                startLine: currentNote.startLine,
                startSide: currentNote.startSide || savedNote.side,
              }
            : {}),
          reviewFor,
        });
      }
      close(n);
    }
    function insertSuggestion() {
      const start =
        currentNote.startLine && currentNote.startLine < currentNote.line
          ? currentNote.startLine
          : currentNote.line;
      const snippet =
        collectRangeCode(currentNote.side, start, currentNote.line) ||
        currentNote.code;
      const block = "```suggestion\n" + snippet + "\n```";
      const prev = savedNote?.body || "";
      const next = prev ? prev.trimEnd() + "\n\n" + block : block;
      change({
        ...currentNote,
        body: next,
      });
      setPreviewMode(false);
    }
    return (
      <div className="comment" key={n.side + n.line} id={noteAnchor(n)}>
        <div className="row caption">
          {review && (
            <span className="rw-review-avatar" title={review.viewer}>
              {review.viewer?.[0]?.toUpperCase() || "我"}
            </span>
          )}
          <strong className="grow cut" title={n.path}>
            {n.path} · {lineLabel(currentNote)}
          </strong>
          {review &&
            !editing &&
            (staged ? (
              <button
                className="rw-review-badge"
                onClick={review.open}
                title="查看待提交审查"
              >
                待提交 · {review.count}
              </button>
            ) : (
              <span className="rw-private-label">
                {savedNote?.reviewFor ? "版本已变 · 未加入" : "仅本地"}
              </span>
            ))}
          {!editing && (
            <button
              title="删除批注"
              aria-label="删除批注"
              onClick={() => change({ ...n, body: "" })}
            >
              <Trash2 />
            </button>
          )}
        </div>
        {editing ? (
          <>
            <div className="rw-editor-tabs">
              <button
                type="button"
                aria-pressed={!previewMode}
                onClick={() => setPreviewMode(false)}
              >
                编写
              </button>
              <button
                type="button"
                aria-pressed={previewMode}
                onClick={() => setPreviewMode(true)}
              >
                预览
              </button>
              <span className="grow" />
              <button
                type="button"
                title="插入代码建议卡片"
                onClick={insertSuggestion}
              >
                <Code2 size={13} />
                建议修改
              </button>
            </div>
            {previewMode ? (
              <div className="rw-comment-preview">
                {savedNote?.body.trim() ? (
                  <RichCommentBody
                    body={savedNote.body}
                    original={currentNote.code}
                    renderMarkdown={renderMarkdown}
                  />
                ) : (
                  <span className="caption">暂无内容可预览</span>
                )}
              </div>
            ) : (
              <textarea
                id={noteAnchor(n) + "-editor"}
                aria-label={lineLabel(currentNote) + "的批注"}
                autoFocus
                maxLength={10000}
                placeholder={
                  review
                    ? "留下评论（支持 Markdown 与 ```suggestion）"
                    : "写下修改建议…"
                }
                value={savedNote?.body || ""}
                onChange={(e) =>
                  change({
                    ...currentNote,
                    ...(savedNote?.reviewFor
                      ? { reviewFor: savedNote.reviewFor }
                      : {}),
                    body: e.target.value,
                  })
                }
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    cancel();
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    if (canSave) saveDraft(false);
                  }
                }}
              />
            )}
            <div className="row wrap comment-actions">
              <span className="grow" />
              <button onClick={cancel}>取消</button>
              <button
                className={review && inPatch ? "soft" : "primary"}
                title="仅保存在本地 · Ctrl + Enter"
                disabled={!canSave}
                onClick={() => saveDraft(false)}
              >
                <Check />
                保存批注
              </button>
              {review && inPatch && (
                <>
                  <button
                    className="soft"
                    disabled={!canSave}
                    onClick={() => savedNote && review.preview(savedNote)}
                    title="预览并确认后，只发布这一条 GitHub 行内评论"
                  >
                    单独评论…
                  </button>
                  <button
                    className="primary"
                    disabled={!canSave}
                    onClick={() => saveDraft(true)}
                    title="仅加入本地审查草稿，可以在最后一起确认发布"
                  >
                    {staged
                      ? "保留在审查中"
                      : review.count
                        ? "加入审查"
                        : "开始审查"}
                  </button>
                </>
              )}
            </div>
            {review && (
              <div className="rw-inline-help">
                {inPatch
                  ? "保存批注仅供本地使用。加入审查后，需另行确认才会发布到 GitHub。"
                  : "此行属于展开的上下文行，仅可保存为本地批注，不能直接提交到 GitHub Review。"}
              </div>
            )}
          </>
        ) : (
          <>
            <button
              className="note"
              style={{ display: "block", width: "100%" }}
              onClick={() => begin(savedNote || n)}
            >
              <RichCommentBody
                body={savedNote?.body || ""}
                original={savedNote?.code}
                renderMarkdown={renderMarkdown}
              />
            </button>
            {review && savedNote && inPatch && (
              <div className="row comment-actions">
                <span className="grow" />
                <button
                  onClick={() =>
                    change({
                      ...savedNote,
                      reviewFor: staged ? undefined : review.revision,
                    })
                  }
                >
                  {staged ? "移出审查" : review.count ? "加入审查" : "开始审查"}
                </button>
                {staged && (
                  <button className="soft" onClick={review.open}>
                    查看审查草稿
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="rw-code-scroll">
      <div
        className={
          "code " + (split ? "split " : "") + (wrap ? "wrap" : "nowrap")
        }
      >
        {rows.map((row, i) => {
          if (row.type === "separator") {
            const gapCount = row.gapEnd - row.gapStart + 1;
            const canExpandHere =
              !!onExpandLines && (row.isBottom || gapCount > 0);
            return (
              <div className="hunk-separator" key={"sep-" + i}>
                {canExpandHere &&
                  (row.isBottom ? (
                    <button
                      type="button"
                      className="hunk-expand-btn"
                      disabled={expanding}
                      onClick={() =>
                        void onExpandLines!(row.gapStart, row.gapStart + 19)
                      }
                    >
                      <ChevronDown size={13} />
                      展开下方 20 行
                    </button>
                  ) : gapCount <= 20 ? (
                    <button
                      type="button"
                      className="hunk-expand-btn"
                      disabled={expanding}
                      onClick={() =>
                        void onExpandLines!(row.gapStart, row.gapEnd)
                      }
                    >
                      展开全部 {gapCount} 行上下文
                    </button>
                  ) : (
                    <>
                      {row.gapStart > 1 && (
                        <button
                          type="button"
                          className="hunk-expand-btn"
                          disabled={expanding}
                          onClick={() =>
                            void onExpandLines!(
                              row.gapStart,
                              row.gapStart + 19,
                            )
                          }
                        >
                          <ChevronDown size={13} />
                          向下展开 20 行
                        </button>
                      )}
                      <button
                        type="button"
                        className="hunk-expand-btn"
                        disabled={expanding}
                        onClick={() =>
                          void onExpandLines!(
                            Math.max(row.gapStart, row.gapEnd - 19),
                            row.gapEnd,
                          )
                        }
                      >
                        <ChevronUp size={13} />
                        向上展开 20 行
                      </button>
                      {gapCount <= 120 && (
                        <button
                          type="button"
                          className="hunk-expand-btn"
                          disabled={expanding}
                          onClick={() =>
                            void onExpandLines!(row.gapStart, row.gapEnd)
                          }
                        >
                          全部 {gapCount} 行
                        </button>
                      )}
                    </>
                  ))}
                {row.hunkText && (
                  <span className="hunk-header-text">{row.hunkText}</span>
                )}
              </div>
            );
          }
          const l = row.left;
          const r = row.right;
          const pairLines = [l, l === r ? undefined : r].filter(
            (x): x is Line => !!x,
          );
          const pairThreads = pairLines.flatMap(
            (line) => threads.get(line) ?? [],
          );
          const pairFindings = pairLines.flatMap(
            (line) => findingMap.get(line) ?? [],
          );
          return (
            <div key={i}>
              <div className="pair">
                {cell(l, false, i, row.expanded)}
                {split && cell(r, true, i, row.expanded)}
              </div>
              {[l === r ? undefined : anchor(l), anchor(r)].map(
                (n) => n && editor(n),
              )}
              {pairFindings.map((f) => (
                <FindingCard
                  key={f.id}
                  finding={f}
                  originalCode={
                    (f.side === "LEFT" ? l?.text : (r ?? l)?.text) || ""
                  }
                  renderMarkdown={renderMarkdown}
                  onFix={(item) => onFixFinding?.(item)}
                  onConvertToNote={(item) => onConvertFinding?.(item)}
                  onDismiss={(id) => onDismissFinding?.(id)}
                />
              ))}
              {pairThreads.map((c) => (
                <InlineThread
                  key={c.anchor!.id}
                  comment={c}
                  session={review?.session}
                  canResolve={!!review}
                  canReply={!!review}
                  originalCode={
                    (c.anchor?.side === "LEFT" ? l?.text : (r ?? l)?.text) || ""
                  }
                  renderMarkdown={renderMarkdown}
                  onChanged={review?.replied}
                  onAskChat={onAskChat}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
