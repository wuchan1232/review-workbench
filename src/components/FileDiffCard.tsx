import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  ArrowUpRight,
  MessageSquare,
  Sparkles,
  LoaderCircle,
} from "lucide-react";
import { call, openFile } from "../bridge";
import { copyToClipboard } from "../copy";
import { Code } from "../Code";
import { Counts } from "../Files";
import { hasTarget, type RemoteComment } from "../remote-review";
import { FindingCard } from "./FindingCard";
import type {
  Diff,
  FileChange,
  Note,
  ReviewFinding,
} from "../types";

function splitFilePath(path: string) {
  const idx = path.lastIndexOf("/");
  if (idx < 0) return { dir: "", base: path };
  return { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) };
}

export function FileDiffCard({
  file,
  session,
  scrollRoot,
  eagerLoad,
  diffData,
  diffError,
  diffLoading,
  onRequestLoad,
  collapsed,
  onToggleCollapse,
  done,
  onToggleDone,
  split,
  wrap,
  wordDiff,
  notes,
  onEditNote,
  remoteComments,
  findings,
  revision,
  reviewConfig,
  fullDiffLink,
  canOpenFile,
  findQuery,
  activeFindFile,
  activeFindRow,
  renderMarkdown,
  onAskChat,
  onFixFinding,
  onConvertFinding,
  onDismissFinding,
  onProblem,
}: {
  file: FileChange;
  session: string;
  scrollRoot: HTMLElement | null;
  eagerLoad: boolean;
  diffData?: Diff & { total: number };
  diffError?: string;
  diffLoading?: boolean;
  onRequestLoad: (append?: boolean) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  done: boolean;
  onToggleDone: () => void;
  split: boolean;
  wrap: boolean;
  wordDiff: boolean;
  notes: Note[];
  onEditNote: (n: Note) => void;
  remoteComments?: RemoteComment[];
  findings: ReviewFinding[];
  revision?: string;
  reviewConfig?: {
    revision: string;
    count: number;
    preview: (n: Note) => void;
    open: () => void;
    viewer?: string;
    session: string;
    replied: () => Promise<void>;
  };
  fullDiffLink?: ReactNode;
  canOpenFile: boolean;
  findQuery: string;
  activeFindFile: string;
  activeFindRow: number;
  renderMarkdown: (md: string) => ReactNode;
  onAskChat?: (prompt: string) => void;
  onFixFinding?: (f: ReviewFinding) => void;
  onConvertFinding?: (f: ReviewFinding) => void;
  onDismissFinding?: (id: string) => void;
  onProblem: (e: unknown) => void;
}) {
  const cardRef = useRef<HTMLElement>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [extraLines, setExtraLines] = useState<Map<number, string>>(
    () => new Map(),
  );
  const [totalLines, setTotalLines] = useState<number>();
  const [expanding, setExpanding] = useState(false);
  const [expandError, setExpandError] = useState("");

  useEffect(() => {
    setExtraLines(new Map());
    setTotalLines(undefined);
    setExpandError("");
  }, [session, file.id, file.stamp]);

  useEffect(() => {
    if (collapsed || diffData || diffLoading || diffError) return;
    if (eagerLoad) {
      onRequestLoad(false);
      return;
    }
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      onRequestLoad(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          onRequestLoad(false);
        }
      },
      { root: scrollRoot, rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [collapsed, diffData, diffLoading, diffError, eagerLoad, scrollRoot]);

  async function expandLines(startLine: number, endLine: number) {
    if (expanding) return;
    setExpanding(true);
    setExpandError("");
    try {
      const res = await call<{
        lines: { line: number; text: string }[];
        totalLines: number;
      }>("file_lines", {
        session,
        file: file.id,
        startLine,
        endLine,
      });
      setTotalLines(res.totalLines);
      setExtraLines((prev) => {
        const next = new Map(prev);
        for (const item of res.lines) next.set(item.line, item.text);
        return next;
      });
    } catch (e) {
      setExpandError(e instanceof Error ? e.message : "无法展开上下文行");
    } finally {
      setExpanding(false);
    }
  }

  const { dir, base } = splitFilePath(file.path);
  const remoteCount =
    revision && remoteComments
      ? remoteComments.filter(
          (c) => c.path === file.path && hasTarget(c, revision),
        ).length
      : 0;
  const unanchoredFindings = diffData
    ? findings.filter(
        (f) =>
          !diffData.lines.some((l) =>
            f.side === "LEFT" ? l.left === f.line : l.right === f.line,
          ),
      )
    : [];

  return (
    <section
      ref={cardRef}
      id={"diff-card-" + file.id}
      data-file-id={file.id}
      className={"rw-file-card" + (collapsed ? " collapsed" : "")}
    >
      <header className="rw-file-head">
        <button
          type="button"
          className="rw-file-head-toggle"
          aria-expanded={!collapsed}
          aria-label={(collapsed ? "展开 " : "折叠 ") + file.path}
          onClick={onToggleCollapse}
        >
          {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
        </button>
        <span className="rw-file-status" data-status={file.status}>
          {file.status}
        </span>
        <button
          type="button"
          className="rw-file-path-btn grow cut"
          title={(file.old ? file.old + " → " : "") + file.path}
          onClick={onToggleCollapse}
        >
          {file.old && <span className="rw-file-dir">{file.old} → </span>}
          {dir && <span className="rw-file-dir">{dir}</span>}
          <span className="rw-file-base">{base}</span>
        </button>
        <button
          type="button"
          className="rw-toolbar-btn"
          title="复制文件路径"
          aria-label={"复制路径 " + file.path}
          onClick={() => {
            void copyToClipboard(file.path).then((ok) => {
              if (!ok) return;
              setCopiedPath(true);
              window.setTimeout(() => setCopiedPath(false), 1400);
            });
          }}
        >
          {copiedPath ? <Check size={13} /> : <Copy size={13} />}
        </button>
        {findings.length > 0 && (
          <span className="rw-file-pill findings" title="AI 审查发现">
            <Sparkles size={11} />
            {findings.length}
          </span>
        )}
        {(notes.length > 0 || remoteCount > 0) && (
          <span className="rw-file-pill" title="行内批注与讨论">
            <MessageSquare size={11} />
            {notes.length + remoteCount}
          </span>
        )}
        <Counts files={[file]} />
        {canOpenFile && diffData?.uri && (
          <button
            type="button"
            className="rw-toolbar-btn"
            title="在侧栏打开源文件"
            aria-label={"在侧栏打开 " + file.path}
            onClick={() => openFile(diffData.uri!).catch(onProblem)}
          >
            <ArrowUpRight size={14} />
          </button>
        )}
        <label className={"rw-file-viewed" + (done ? " checked" : "")}>
          <input
            type="checkbox"
            checked={done}
            aria-label={"标记已审阅 " + file.path}
            onChange={onToggleDone}
          />
          <span>已审阅</span>
        </label>
      </header>

      {!collapsed && (
        <div className="rw-file-body">
          {unanchoredFindings.map((f) => (
            <FindingCard
              key={f.id}
              finding={f}
              renderMarkdown={renderMarkdown}
              onFix={(item) => onFixFinding?.(item)}
              onConvertToNote={(item) => onConvertFinding?.(item)}
              onDismiss={(id) => onDismissFinding?.(id)}
            />
          ))}
          {expandError && (
            <div className="alert row">
              <span className="grow">{expandError}</span>
              <button onClick={() => setExpandError("")}>关闭</button>
            </div>
          )}
          {diffData && (
            <>
              <Code
                file={file}
                review={reviewConfig}
                remote={remoteComments}
                findings={findings}
                revision={revision}
                lines={diffData.lines}
                split={split}
                wrap={wrap}
                wordDiff={wordDiff}
                notes={notes}
                change={onEditNote}
                extraLines={extraLines}
                totalLines={totalLines ?? diffData.fileLineCount}
                onExpandLines={expandLines}
                expanding={expanding}
                findQuery={findQuery}
                activeFindRow={activeFindFile === file.id ? activeFindRow : -1}
                renderMarkdown={renderMarkdown}
                onAskChat={onAskChat}
                onFixFinding={onFixFinding}
                onConvertFinding={onConvertFinding}
                onDismissFinding={onDismissFinding}
              />
              {diffData.notice && (
                <div className="center" style={{ padding: 18 }}>
                  <p>{diffData.notice}</p>
                  {fullDiffLink}
                </div>
              )}
              {!diffError && diffData.total > diffData.lines.length && (
                <button
                  className="soft more"
                  disabled={diffLoading}
                  onClick={() => onRequestLoad(true)}
                >
                  继续加载 · {diffData.lines.length} / {diffData.total}
                </button>
              )}
            </>
          )}
          {diffLoading && !diffData && (
            <div className="row caption" style={{ padding: "14px 16px" }}>
              <LoaderCircle size={14} className="spin" />
              <span>正在加载 {file.path} 的差异…</span>
            </div>
          )}
          {!diffLoading && diffError && (
            <div role="alert" className="alert row wrap">
              <span className="grow">
                {diffData ? "后续差异加载失败" : "差异加载失败"}：{diffError}
              </span>
              <button
                className="soft"
                onClick={() => onRequestLoad(!!diffData)}
              >
                重试加载差异
              </button>
              {fullDiffLink}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
