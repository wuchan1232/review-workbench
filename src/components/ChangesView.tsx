import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { call } from "../bridge";
import { isGeneratedOrTestFile } from "../findings";
import { hasTarget, type RemoteComment } from "../remote-review";
import { noteAnchor } from "../Code";
import { Files } from "../Files";
import { ChangesToolbar } from "./ChangesToolbar";
import { FileDiffCard } from "./FileDiffCard";
import type {
  Commit,
  Diff,
  FileChange,
  Note,
  Preferences,
  ReviewFinding,
  View,
} from "../types";

type DiffState = {
  data?: Diff & { total: number };
  loading?: boolean;
  error?: string;
};

export function ChangesView({
  view,
  activeSession,
  files,
  commits,
  selectedCommit,
  onSelectCommit,
  remoteComments,
  findings,
  activeFile,
  onSelectFile,
  onToggleDone,
  notes,
  onEditNote,
  prefs,
  onPatchPrefs,
  reviewConfig,
  renderMarkdown,
  canOpenFile,
  fullDiffLink,
  narrowFilesOpen,
  onToggleNarrowFiles,
  onClosePanels,
  queryFilter,
  findOpen,
  onToggleFind,
  onOpenQuickJump,
  onOpenShortcuts,
  onAskChat,
  onFixFinding,
  onConvertFinding,
  onDismissFinding,
  onProblem,
  jump,
  onJumpHandled,
  scrollRef,
}: {
  view: View;
  activeSession: string;
  files: FileChange[];
  commits?: Commit[];
  selectedCommit: string;
  onSelectCommit: (sha: string) => void;
  remoteComments?: RemoteComment[];
  findings: ReviewFinding[];
  activeFile: string;
  onSelectFile: (id: string) => void;
  onToggleDone: (f: FileChange) => void;
  notes: Note[];
  onEditNote: (n: Note) => void;
  prefs: Preferences;
  onPatchPrefs: (p: Partial<Preferences>) => void;
  reviewConfig?: {
    revision: string;
    count: number;
    preview: (n: Note) => void;
    open: () => void;
    viewer?: string;
    session: string;
    replied: () => Promise<void>;
  };
  renderMarkdown: (md: string) => ReactNode;
  canOpenFile: boolean;
  fullDiffLink?: ReactNode;
  narrowFilesOpen: boolean;
  onToggleNarrowFiles: () => void;
  onClosePanels: () => void;
  queryFilter: string;
  findOpen: boolean;
  onToggleFind: () => void;
  onOpenQuickJump: () => void;
  onOpenShortcuts: () => void;
  onAskChat?: (prompt: string) => void;
  onFixFinding?: (f: ReviewFinding) => void;
  onConvertFinding?: (f: ReviewFinding) => void;
  onDismissFinding?: (id: string) => void;
  onProblem: (e: unknown) => void;
  jump?: Note | { file: string; remoteId: string } | { finding: ReviewFinding };
  onJumpHandled: () => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const treeOpen = prefs.fileTreeOpen ?? true;
  const treeWidth = prefs.fileTreeWidth ?? 260;
  const split = prefs.diffMode === "split";
  const wrap = prefs.wordWrap ?? true;
  const wordDiff = prefs.wordDiff ?? true;
  const hideWs = prefs.hideWhitespace ?? false;
  const collapseGen = prefs.collapseGenerated ?? false;

  const [diffs, setDiffs] = useState<Record<string, DiffState>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const f of files) {
      const hasNotes = notes.some((n) => n.file === f.id);
      const hasFindings = findings.some((x) => x.path === f.path);
      if (hasNotes || hasFindings || f.id === activeFile) continue;
      if (view.progress.done[f.id] === f.stamp) initial.add(f.id);
      else if (collapseGen && isGeneratedOrTestFile(f.path)) initial.add(f.id);
    }
    return initial;
  });
  const [findQuery, setFindQuery] = useState("");
  const [findIdx, setFindIdx] = useState(0);
  const [threadIdx, setThreadIdx] = useState(-1);
  const [dragging, setDragging] = useState(false);
  const [dragWidth, setDragWidth] = useState<number>();
  const dragStart = useRef<{ x: number; w: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  const epochRef = useRef(0);
  const scrollLockRef = useRef(0);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      epochRef.current++;
    };
  }, []);

  useEffect(() => {
    if (!collapseGen) return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      for (const f of files) {
        if (isGeneratedOrTestFile(f.path)) next.add(f.id);
      }
      return next;
    });
  }, [collapseGen]);

  async function loadFileDiff(f: FileChange, append = false) {
    const cacheKey = f.id;
    const prev = diffs[cacheKey];
    if (prev?.loading) return;
    const myEpoch = epochRef.current;
    setDiffs((old) => ({
      ...old,
      [cacheKey]: { ...old[cacheKey], loading: true, error: undefined },
    }));
    try {
      const offset = append ? prev?.data?.lines.length || 0 : 0;
      const data = await call<Diff & { total: number }>("diff", {
        session: activeSession,
        file: f.id,
        offset,
        ...(hideWs ? { ignoreWhitespace: true } : {}),
      });
      if (epochRef.current !== myEpoch) return;
      setDiffs((old) => {
        const cur = old[cacheKey]?.data;
        const merged =
          append && cur
            ? { ...data, lines: [...cur.lines, ...data.lines] }
            : data;
        return { ...old, [cacheKey]: { data: merged, loading: false } };
      });
    } catch (e) {
      if (epochRef.current !== myEpoch) return;
      setDiffs((old) => ({
        ...old,
        [cacheKey]: {
          ...old[cacheKey],
          loading: false,
          error: e instanceof Error ? e.message : "差异加载失败",
        },
      }));
    }
  }

  function revealAndScrollToFile(fileId: string, elementId?: string) {
    scrollLockRef.current = Date.now() + 700;
    onSelectFile(fileId);
    setCollapsed((prev) => {
      if (!prev.has(fileId)) return prev;
      const next = new Set(prev);
      next.delete(fileId);
      return next;
    });
    const targetFile = files.find((f) => f.id === fileId);
    if (targetFile && !diffs[fileId]?.data && !diffs[fileId]?.loading) {
      void loadFileDiff(targetFile, false);
    }
    requestAnimationFrame(() => {
      const targetEl = elementId
        ? document.getElementById(elementId)
        : document.getElementById("diff-card-" + fileId);
      if (targetEl instanceof HTMLDetailsElement) {
        targetEl.open = true;
        targetEl.focus({ preventScroll: true });
      }
      targetEl?.scrollIntoView({
        block: elementId ? "center" : "start",
        behavior: "instant" as ScrollBehavior,
      });
    });
  }

  // Handle cross-view jumps (from Overview threads, Footer notes, AI findings, Chat file:line links)
  useEffect(() => {
    if (!jump) return;
    const fileId = "finding" in jump
      ? files.find((f) => f.path === jump.finding.path)?.id
      : jump.file;
    if (!fileId) {
      onJumpHandled();
      return;
    }
    const targetFile = files.find((f) => f.id === fileId);
    if (!targetFile) {
      onJumpHandled();
      return;
    }
    setCollapsed((prev) => {
      if (!prev.has(fileId)) return prev;
      const next = new Set(prev);
      next.delete(fileId);
      return next;
    });
    const d = diffs[fileId];
    if (!d?.data && !d?.loading && !d?.error) {
      void loadFileDiff(targetFile, false);
      return;
    }
    if (d?.loading || !d?.data) return;
    const elId = "remoteId" in jump
      ? "remote-" + jump.remoteId
      : "finding" in jump
        ? "finding-" + jump.finding.id
        : noteAnchor(jump);
    const node = document.getElementById(elId);
    if (node) {
      scrollLockRef.current = Date.now() + 700;
      if (node instanceof HTMLDetailsElement) {
        node.open = true;
        node.focus({ preventScroll: true });
      }
      node.scrollIntoView({ block: "center" });
      node
        .querySelector<HTMLElement>(".note,textarea")
        ?.focus({ preventScroll: true });
      onJumpHandled();
    } else if (d.data.lines.length && d.data.total > d.data.lines.length) {
      void loadFileDiff(targetFile, true);
    } else {
      document.getElementById("diff-card-" + fileId)?.scrollIntoView({ block: "start" });
      onJumpHandled();
    }
  }, [jump, diffs, files]);

  // Scroll-Spy: highlight the file card currently near the top of the diff scroll area.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < scrollLockRef.current) return;
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const topId = visible[0]?.target.getAttribute("data-file-id");
        if (topId && topId !== activeFile) onSelectFile(topId);
      },
      { root, rootMargin: "-10% 0px -75% 0px", threshold: 0 },
    );
    for (const el of root.querySelectorAll(".rw-file-card"))
      observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRef, files, activeFile]);

  // Ordered anchors for prev/next comment/finding stepper
  const threadAnchors = useMemo(() => {
    const items: { fileId: string; elementId: string }[] = [];
    for (const f of files) {
      const fFindings = findings.filter((x) => x.path === f.path);
      for (const x of fFindings) {
        items.push({ fileId: f.id, elementId: "finding-" + x.id });
      }
      const fNotes = notes.filter((n) => n.file === f.id);
      for (const n of fNotes) {
        items.push({ fileId: f.id, elementId: noteAnchor(n) });
      }
      if (view.pr && remoteComments) {
        for (const c of remoteComments) {
          if (c.path === f.path && hasTarget(c, view.pr.sha) && c.anchor) {
            items.push({ fileId: f.id, elementId: "remote-" + c.anchor.id });
          }
        }
      }
    }
    return items;
  }, [files, findings, notes, remoteComments, view.pr?.sha]);

  function stepThread(dir: -1 | 1) {
    if (!threadAnchors.length) return;
    const next =
      (threadIdx + dir + threadAnchors.length) % threadAnchors.length;
    setThreadIdx(next);
    const target = threadAnchors[next];
    revealAndScrollToFile(target.fileId, target.elementId);
  }

  // In-page Find across loaded diffs
  const findHits = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: { fileId: string; rowIndex: number }[] = [];
    for (const f of files) {
      if (collapsed.has(f.id)) continue;
      const d = diffs[f.id]?.data;
      if (!d) continue;
      const rows = split ? null : d.lines;
      const targetList = rows || d.lines;
      targetList.forEach((l, idx) => {
        if (l.kind !== "@" && l.kind !== "\\" && l.text.toLowerCase().includes(q)) {
          hits.push({ fileId: f.id, rowIndex: idx });
        }
      });
    }
    return hits;
  }, [findQuery, files, collapsed, diffs, split]);

  const activeHit = findHits[findIdx % Math.max(1, findHits.length)];
  function jumpFind(delta: -1 | 1) {
    if (!findHits.length) return;
    const next = (findIdx + delta + findHits.length) % findHits.length;
    setFindIdx(next);
    const hit = findHits[next];
    revealAndScrollToFile(hit.fileId);
    requestAnimationFrame(() => {
      document
        .querySelector(".cell.find-hit-active")
        ?.scrollIntoView({ block: "center" });
    });
  }

  const allCollapsed = files.length > 0 && files.every((f) => collapsed.has(f.id));
  function toggleCollapseAll() {
    if (allCollapsed) setCollapsed(new Set());
    else setCollapsed(new Set(files.map((f) => f.id)));
  }

  const overlayMode = containerWidth < 660;
  const maxAllowed = Math.max(
    180,
    Math.min(520, Math.floor(containerWidth * 0.44)),
  );

  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || overlayMode) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { x: e.clientX, w: Math.min(dragWidth ?? treeWidth, maxAllowed) };
    setDragging(true);
  }
  function moveResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (!dragStart.current) return;
    const next = Math.min(
      maxAllowed,
      Math.max(180, Math.round(dragStart.current.w + (dragStart.current.x - e.clientX))),
    );
    setDragWidth(next);
  }
  function endResize() {
    if (!dragStart.current) return;
    const finalW = Math.min(maxAllowed, Math.max(180, dragWidth ?? treeWidth));
    dragStart.current = null;
    setDragging(false);
    setDragWidth(undefined);
    onPatchPrefs({ fileTreeWidth: finalW });
  }

  const effectiveWidth = Math.min(dragWidth ?? treeWidth, maxAllowed);
  const showSidebar = overlayMode ? narrowFilesOpen : treeOpen;
  const viewForFiles: View = { ...view, files };

  return (
    <div
      ref={rootRef}
      className="rw-changes grow"
      data-overlay={overlayMode ? "true" : undefined}
    >
      <ChangesToolbar
        files={files}
        fileCount={files.length}
        treeOpen={showSidebar}
        onToggleTree={() =>
          overlayMode
            ? onToggleNarrowFiles()
            : onPatchPrefs({ fileTreeOpen: !treeOpen })
        }
        allCollapsed={allCollapsed}
        onToggleCollapseAll={toggleCollapseAll}
        commits={view.pr ? commits : undefined}
        selectedCommit={selectedCommit}
        onSelectCommit={onSelectCommit}
        threadIndex={threadIdx}
        threadTotal={threadAnchors.length}
        onStepThread={stepThread}
        split={split}
        onToggleSplit={(next) =>
          onPatchPrefs({ diffMode: next ? "split" : "unified" })
        }
        prefs={prefs}
        onPatchPrefs={onPatchPrefs}
        findOpen={findOpen}
        onToggleFind={onToggleFind}
        onOpenQuickJump={onOpenQuickJump}
        onOpenShortcuts={onOpenShortcuts}
      />

      {findOpen && (
        <div className="rw-find-bar" role="search" aria-label="在 Diff 中查找">
          <input
            autoFocus
            placeholder="在已加载 Diff 中查找文本…"
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                onToggleFind();
              } else if (e.key === "Enter") {
                e.preventDefault();
                jumpFind(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="rw-find-count">
            {findQuery.trim()
              ? findHits.length
                ? `${(findIdx % findHits.length) + 1} / ${findHits.length}`
                : "0 个结果"
              : ""}
          </span>
          <button
            type="button"
            title="上一个匹配"
            disabled={!findHits.length}
            onClick={() => jumpFind(-1)}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            title="下一个匹配"
            disabled={!findHits.length}
            onClick={() => jumpFind(1)}
          >
            <ChevronDown size={14} />
          </button>
          <span className="grow" />
          <button type="button" title="关闭查找" onClick={onToggleFind}>
            <X size={14} />
          </button>
        </div>
      )}

      <div
        className="rw-changes-body diff scroll grow"
        data-pull-request-code-scroll="true"
        ref={scrollRef}
      >
        {files.map((f, idx) => {
          const d = diffs[f.id] || {};
          const done = view.progress.done[f.id] === f.stamp;
          const fileFindings = findings.filter((x) => x.path === f.path);
          return (
            <FileDiffCard
              key={activeSession + "-" + f.id}
              file={f}
              session={activeSession}
              scrollRoot={scrollRef.current}
              eagerLoad={idx < 4 || f.id === activeFile}
              diffData={d.data}
              diffError={d.error}
              diffLoading={d.loading}
              onRequestLoad={(append) => void loadFileDiff(f, append)}
              collapsed={collapsed.has(f.id)}
              onToggleCollapse={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  if (next.has(f.id)) next.delete(f.id);
                  else next.add(f.id);
                  return next;
                })
              }
              done={done}
              onToggleDone={() => {
                const becomingDone = view.progress.done[f.id] !== f.stamp;
                const hasActiveNotes = notes.some((n) => n.file === f.id);
                onToggleDone(f);
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  if (becomingDone && !hasActiveNotes) next.add(f.id);
                  else next.delete(f.id);
                  return next;
                });
              }}
              split={split}
              wrap={wrap}
              wordDiff={wordDiff}
              notes={notes.filter((n) => n.file === f.id)}
              onEditNote={onEditNote}
              remoteComments={view.pr ? remoteComments : undefined}
              findings={fileFindings}
              revision={view.pr?.sha}
              reviewConfig={reviewConfig}
              fullDiffLink={fullDiffLink}
              canOpenFile={canOpenFile}
              findQuery={findQuery}
              activeFindFile={activeHit?.fileId || ""}
              activeFindRow={activeHit?.rowIndex ?? -1}
              renderMarkdown={renderMarkdown}
              onAskChat={onAskChat}
              onFixFinding={onFixFinding}
              onConvertFinding={onConvertFinding}
              onDismissFinding={onDismissFinding}
              onProblem={onProblem}
            />
          );
        })}
      </div>

      {overlayMode && narrowFilesOpen && (
        <button
          className="rw-files-dismiss"
          aria-label="关闭变更文件"
          onClick={onClosePanels}
        />
      )}

      {showSidebar && (
        <div
          className="rw-changes-sidebar"
          style={overlayMode ? undefined : { width: effectiveWidth }}
        >
          {!overlayMode && (
            <div
              className="rw-tree-resizer"
              role="separator"
              aria-label="调整文件树宽度"
              aria-orientation="vertical"
              aria-valuemin={180}
              aria-valuemax={maxAllowed}
              aria-valuenow={effectiveWidth}
              tabIndex={0}
              data-dragging={dragging ? "true" : undefined}
              onPointerDown={startResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  onPatchPrefs({ fileTreeWidth: Math.min(maxAllowed, effectiveWidth + 16) });
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  onPatchPrefs({ fileTreeWidth: Math.max(180, effectiveWidth - 16) });
                }
              }}
            />
          )}
          <Files
            v={viewForFiles}
            remote={view.pr ? remoteComments : undefined}
            findings={findings}
            active={activeFile}
            select={(id) => revealAndScrollToFile(id)}
            toggle={(f) => {
              const becomingDone = view.progress.done[f.id] !== f.stamp;
              const hasActiveNotes = notes.some((n) => n.file === f.id);
              onToggleDone(f);
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (becomingDone && !hasActiveNotes) next.add(f.id);
                else next.delete(f.id);
                return next;
              });
            }}
            query={queryFilter}
          />
        </div>
      )}
    </div>
  );
}
