import {
  PanelRight,
  ChevronsUpDown,
  ChevronsDownUp,
  Rows2,
  Columns2,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  Check,
  Search,
  Command,
  Keyboard,
} from "lucide-react";
import { Menu } from "../Menu";
import { Counts } from "../Files";
import type { Commit, FileChange, Preferences } from "../types";

export function ChangesToolbar({
  files,
  fileCount,
  treeOpen,
  onToggleTree,
  allCollapsed,
  onToggleCollapseAll,
  commits,
  selectedCommit,
  onSelectCommit,
  threadIndex,
  threadTotal,
  onStepThread,
  split,
  onToggleSplit,
  prefs,
  onPatchPrefs,
  findOpen,
  onToggleFind,
  onOpenQuickJump,
  onOpenShortcuts,
}: {
  files: FileChange[];
  fileCount: number;
  treeOpen: boolean;
  onToggleTree: () => void;
  allCollapsed: boolean;
  onToggleCollapseAll: () => void;
  commits?: Commit[];
  selectedCommit: string;
  onSelectCommit: (sha: string) => void;
  threadIndex: number;
  threadTotal: number;
  onStepThread: (dir: -1 | 1) => void;
  split: boolean;
  onToggleSplit: (split: boolean) => void;
  prefs: Preferences;
  onPatchPrefs: (p: Partial<Preferences>) => void;
  findOpen: boolean;
  onToggleFind: () => void;
  onOpenQuickJump: () => void;
  onOpenShortcuts: () => void;
}) {
  const wrap = prefs.wordWrap ?? true;
  const wordDiff = prefs.wordDiff ?? true;
  const hideWs = prefs.hideWhitespace ?? false;
  const collapseGen = prefs.collapseGenerated ?? false;

  return (
    <div
      className="toolbar row wrap"
      id="review-pull-request-toolbar"
      role="toolbar"
      aria-label="变更工具栏"
    >
      <div className="rw-toolbar-group">
        <button
          type="button"
          className="rw-toolbar-btn"
          title={allCollapsed ? "全部展开文件 Diff" : "全部折叠文件 Diff"}
          aria-label={allCollapsed ? "全部展开文件 Diff" : "全部折叠文件 Diff"}
          onClick={onToggleCollapseAll}
        >
          {allCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
        </button>
        <span className="caption" style={{ paddingInline: 4 }}>
          {fileCount} 个文件
        </span>
        <Counts files={files} />
      </div>

      {!!commits && commits.length > 1 && (
        <select
          className="rw-commit-filter"
          aria-label="按提交筛选"
          value={selectedCommit}
          onChange={(e) => onSelectCommit(e.target.value)}
        >
          <option value="">全部提交 ({commits.length})</option>
          {commits.map((c) => (
            <option key={c.sha} value={c.sha}>
              {c.sha.slice(0, 7)} · {c.title.slice(0, 40)}
            </option>
          ))}
        </select>
      )}

      <span className="grow" />

      <div className="rw-toolbar-group">
        {threadTotal > 0 && (
          <div className="rw-thread-stepper" aria-label="评论与发现导航">
            <button
              type="button"
              title="上一条评论或发现 ([)"
              aria-label="上一条评论"
              onClick={() => onStepThread(-1)}
            >
              <ChevronLeft />
            </button>
            <span>
              {threadIndex >= 0 ? threadIndex + 1 : 0} / {threadTotal}
            </span>
            <button
              type="button"
              title="下一条评论或发现 (])"
              aria-label="下一条评论"
              onClick={() => onStepThread(1)}
            >
              <ChevronRight />
            </button>
          </div>
        )}

        <button
          type="button"
          className="rw-toolbar-btn"
          title="快速跳转文件 (Ctrl+P)"
          aria-label="快速跳转文件"
          onClick={onOpenQuickJump}
        >
          <Command />
        </button>
        <button
          type="button"
          className="rw-toolbar-btn"
          aria-pressed={findOpen}
          title="在 Diff 中查找 (Ctrl+F)"
          aria-label="在 Diff 中查找"
          onClick={onToggleFind}
        >
          <Search />
        </button>

        <div className="switch row">
          <button
            type="button"
            title="Unified"
            aria-pressed={!split}
            onClick={() => onToggleSplit(false)}
          >
            <Rows2 />
          </button>
          <button
            type="button"
            title="Split"
            aria-pressed={split}
            onClick={() => onToggleSplit(true)}
          >
            <Columns2 />
          </button>
        </div>

        <Menu
          label="Diff 显示选项"
          styleName="rw-toolbar-btn"
          trigger={<SlidersHorizontal />}
        >
          {() => (
            <>
              <small>Diff 显示设置</small>
              <button
                type="button"
                aria-pressed={wrap}
                onClick={() => onPatchPrefs({ wordWrap: !wrap })}
              >
                自动换行
                {wrap && <Check />}
              </button>
              <button
                type="button"
                aria-pressed={wordDiff}
                onClick={() => onPatchPrefs({ wordDiff: !wordDiff })}
              >
                词级差异高亮
                {wordDiff && <Check />}
              </button>
              <button
                type="button"
                aria-pressed={hideWs}
                onClick={() => onPatchPrefs({ hideWhitespace: !hideWs })}
              >
                忽略空白字符
                {hideWs && <Check />}
              </button>
              <button
                type="button"
                aria-pressed={collapseGen}
                onClick={() =>
                  onPatchPrefs({ collapseGenerated: !collapseGen })
                }
              >
                默认折叠测试与生成文件
                {collapseGen && <Check />}
              </button>
              <hr />
              <button type="button" onClick={onOpenShortcuts}>
                键盘快捷键 (?)
                <Keyboard size={14} />
              </button>
            </>
          )}
        </Menu>

        <button
          type="button"
          className="rw-toolbar-btn"
          aria-pressed={treeOpen}
          title="变更文件"
          aria-label="变更文件"
          onClick={onToggleTree}
        >
          <PanelRight />
        </button>
      </div>
    </div>
  );
}
