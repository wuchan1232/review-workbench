import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { ReviewDialog } from "../ReviewDialog";
import type { FileChange } from "../types";

export function QuickFileJump({
  open,
  files,
  onSelect,
  onClose,
}: {
  open: boolean;
  files: FileChange[];
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
    }
  }, [open]);

  const matches = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return files.slice(0, 50);
    return files
      .filter((f) => {
        const hay = (f.path + " " + (f.old || "")).toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 50);
  }, [files, query]);

  if (!open) return null;
  const activeIndex = Math.min(cursor, Math.max(0, matches.length - 1));

  return (
    <ReviewDialog screen="jump" busy={false} close={onClose}>
      <div className="row">
        <Search size={16} />
        <input
          autoFocus
          aria-label="快速跳转文件"
          placeholder="输入文件名或路径片段…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setCursor((i) => Math.min(matches.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && matches[activeIndex]) {
              e.preventDefault();
              onSelect(matches[activeIndex].id);
              onClose();
            }
          }}
        />
        <button type="button" aria-label="关闭" onClick={onClose}>
          <X />
        </button>
      </div>
      <div className="scroll" style={{ maxHeight: "48vh" }}>
        {matches.length ? (
          matches.map((f, idx) => (
            <button
              type="button"
              key={f.id}
              className={"rw-jump-item" + (idx === activeIndex ? " selected" : "")}
              onClick={() => {
                onSelect(f.id);
                onClose();
              }}
            >
              <span className="cut grow">{f.path}</span>
              <span className="stats">
                <em>+{f.plus}</em> <b>−{f.minus}</b>
              </span>
            </button>
          ))
        ) : (
          <p className="caption">没有匹配的文件</p>
        )}
      </div>
    </ReviewDialog>
  );
}

export function ShortcutsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  const rows: [string, string][] = [
    ["Ctrl + P", "快速跳转到变更文件"],
    ["Ctrl + F", "在当前已展开 Diff 中搜索"],
    ["J / K", "下一个 / 上一个变更文件"],
    ["] / [", "下一条 / 上一条行内评论或发现"],
    ["V", "标记当前文件为已审阅并折叠"],
    ["U / S", "切换 Unified / Split 视图"],
    ["F", "显示或隐藏文件树"],
    ["Shift + 点击行号", "选中多行区间添加批注"],
    ["?", "显示或关闭快捷键说明"],
  ];
  return (
    <ReviewDialog screen="shortcuts" busy={false} close={onClose}>
      <div className="row">
        <h3 className="grow" id="review-dialog-title">
          键盘快捷键
        </h3>
        <button type="button" aria-label="关闭" onClick={onClose}>
          <X />
        </button>
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        {rows.map(([keys, desc]) => (
          <div className="row" key={keys} style={{ fontSize: 13 }}>
            <code style={{ minWidth: 130 }}>{keys}</code>
            <span className="caption grow">{desc}</span>
          </div>
        ))}
      </div>
    </ReviewDialog>
  );
}
