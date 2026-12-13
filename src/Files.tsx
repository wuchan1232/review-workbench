import { useMemo, useState, useEffect, useRef } from "react";
import {
  Folder,
  ChevronDown,
  ChevronUp,
  FileCode2,
  MessageSquare,
  Sparkles,
  FolderTree,
  List,
  Filter,
  CheckCheck,
  Search,
  X,
} from "lucide-react";
import type { View, FileChange, ReviewFinding } from "./types";
import { hasTarget, type RemoteComment } from "./remote-review";
import "./file-navigation.css";

export function Counts({ files }: { files: FileChange[] }) {
  const sum = files.reduce((s, f) => [s[0] + f.plus, s[1] + f.minus], [0, 0]);
  return (
    <span className="stats">
      <em>+{sum[0]}</em> <b>−{sum[1]}</b>
    </span>
  );
}

type Directory = {
  name: string;
  path: string;
  children: Directory[];
  leaves: FileChange[];
};

function buildTree(files: FileChange[], depth = 0): Directory {
  const folders = new Map<string, FileChange[]>();
  const leaves: FileChange[] = [];
  for (const file of files) {
    const segments = file.path.split("/");
    if (segments.length <= depth + 1) leaves.push(file);
    else {
      const path = segments.slice(0, depth + 1).join("/");
      const group = folders.get(path);
      if (group) group.push(file);
      else folders.set(path, [file]);
    }
  }
  return {
    name: "",
    path: "",
    children: [...folders].map(([path, group]) => {
      const child = buildTree(group, depth + 1);
      const name = path.split("/").at(-1)!;
      // Compact directory chains only; never hide a sibling file.
      if (!child.leaves.length && child.children.length === 1) {
        const next = child.children[0];
        return { ...next, name: name + "/" + next.name };
      }
      return { ...child, path, name };
    }),
    leaves,
  };
}

export function Files({
  v,
  remote,
  findings,
  active,
  select,
  toggle,
  query,
}: {
  v: View;
  remote?: RemoteComment[];
  findings?: ReviewFinding[];
  active?: string;
  select: (id: string) => void;
  toggle: (f: FileChange) => void;
  query: string;
}) {
  const [tree, mode] = useState(true);
  const [only, filter] = useState(false);
  const [discussions, showDiscussions] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const remoteCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (v.pr)
      for (const c of remote || []) {
        if (c.path && hasTarget(c, v.pr.sha))
          map.set(c.path, (map.get(c.path) || 0) + 1);
      }
    return map;
  }, [remote, v.pr?.sha]);

  const findingCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of findings || []) {
      map.set(f.path, (map.get(f.path) || 0) + 1);
    }
    return map;
  }, [findings]);

  const matchingThreads = discussions && remoteCounts.size > 0;
  const [collapsed, fold] = useState<string[]>([]);
  const [pathQuery, setPathQuery] = useState("");
  const done = (f: FileChange) => v.progress.done[f.id] === f.stamp;
  const n = v.files.filter(done).length;
  const normalized = (s: string) =>
    s.trim().toLowerCase().replaceAll("\\", "/");
  const terms = [normalized(query), normalized(pathQuery)].filter(Boolean);
  const searching = terms.length > 0;
  const files = v.files.filter(
    (f) =>
      (!only || !done(f)) &&
      (!matchingThreads || remoteCounts.has(f.path)) &&
      terms.every(
        (term) =>
          normalized(f.path).includes(term) ||
          (f.old && normalized(f.old).includes(term)),
      ),
  );
  const groups = [...new Set(files.map((f) => f.stage))].map((stage) => {
    const rows = files.filter((f) => f.stage === stage);
    return { stage, rows, dirs: tree ? buildTree(rows) : null };
  });
  const counts = useMemo(() => {
    const stamps = new Map(v.files.map((f) => [f.id, f.stamp]));
    const activeCounts = new Map<string, number>();
    for (const note of Object.values(v.progress.notes))
      if (stamps.get(note.file) === note.stamp)
        activeCounts.set(note.file, (activeCounts.get(note.file) ?? 0) + 1);
    return activeCounts;
  }, [v.files, v.progress.notes]);
  const closed = (stage: string, path: string) =>
    !searching && collapsed.includes(stage + "\0" + path);
  function ordered(dir: Directory, stage: string): FileChange[] {
    return [
      ...dir.children.flatMap((folder) =>
        closed(stage, folder.path) ? [] : ordered(folder, stage),
      ),
      ...dir.leaves,
    ];
  }
  const visible = groups.flatMap(({ stage, rows, dirs }) =>
    dirs ? ordered(dirs, stage) : rows,
  );
  const current = visible.findIndex((f) => f.id === active);
  const previous = current > 0 ? visible[current - 1] : undefined;
  const next = visible[current + 1];

  useEffect(() => {
    if (!active) return;
    listRef.current
      ?.querySelector(".file.selected")
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const changeFile = (f?: FileChange) => {
    if (!f) return;
    // Reveal only ancestors of the chosen match once the filter clears.
    if (searching)
      fold((keys) =>
        keys.filter((key) => !(f.stage + "\0" + f.path).startsWith(key + "/")),
      );
    select(f.id);
  };
  function row(f: FileChange, nest = 0) {
    const notes = counts.get(f.id) ?? 0;
    const remoteCount = remoteCounts.get(f.path) || 0;
    const aiCount = findingCounts.get(f.path) || 0;
    return (
      <div
        key={f.id}
        className={
          "file row " +
          (active === f.id ? "selected " : "") +
          (done(f) ? "read" : "")
        }
        style={{ paddingLeft: nest * 11 + 7 }}
      >
        <input
          type="checkbox"
          aria-label={"已审阅 " + f.path}
          checked={done(f)}
          onChange={() => toggle(f)}
        />
        <button
          type="button"
          onClick={() => changeFile(f)}
          aria-current={active === f.id ? "true" : undefined}
          title={(f.old ? f.old + " → " : "") + f.path}
        >
          <span className="rw-file-status" data-status={f.status} aria-hidden="true">
            {f.status}
          </span>
          <span className="cut grow">
            {tree ? f.path.split("/").at(-1) : f.path}
          </span>
          {aiCount > 0 && (
            <span
              className="rw-file-note-count"
              style={{ color: "var(--gold)" }}
              title={aiCount + " 条 AI 发现"}
            >
              <Sparkles aria-hidden="true" /> {aiCount}
            </span>
          )}
          {notes > 0 && (
            <span className="rw-file-note-count" title={notes + " 条本地批注"}>
              <MessageSquare aria-hidden="true" /> {notes}
            </span>
          )}
          {remoteCount > 0 && (
            <span
              className="rw-file-note-count rw-remote-count"
              title={remoteCount + " 条 GitHub 行内讨论"}
              aria-label={remoteCount + " 条 GitHub 行内讨论"}
            >
              <MessageSquare aria-hidden="true" /> {remoteCount}
            </span>
          )}
          <Counts files={[f]} />
        </button>
      </div>
    );
  }
  function branch(dir: Directory, stage: string, depth = 0) {
    return (
      <>
        {dir.children.map((folder) => {
          const key = stage + "\0" + folder.path;
          const hidden = closed(stage, folder.path);
          return (
            <div key={key}>
              <button
                type="button"
                className="folder"
                style={{ paddingLeft: depth * 11 + 7 }}
                aria-expanded={!hidden}
                aria-disabled={searching}
                title={folder.path}
                onClick={() => {
                  if (searching) return;
                  fold((old) =>
                    hidden ? old.filter((p) => p !== key) : [...old, key],
                  );
                }}
              >
                <ChevronDown
                  aria-hidden="true"
                  style={{ transform: hidden ? "rotate(-90deg)" : "" }}
                />
                <Folder aria-hidden="true" />
                <span className="cut">{folder.name}</span>
              </button>
              {!hidden && branch(folder, stage, depth + 1)}
            </div>
          );
        })}
        {dir.leaves.map((f) => row(f, depth))}
      </>
    );
  }
  return (
    <div className="files" aria-label="变更文件导航">
      <div className="row tools">
        <FileCode2 size={14} aria-hidden="true" style={{ color: "var(--dim)" }} />
        <strong className="grow">变更文件</strong>
        {remoteCounts.size > 0 && (
          <button
            type="button"
            title="仅看有 GitHub 讨论的文件"
            aria-label="仅看有 GitHub 讨论的文件"
            aria-pressed={matchingThreads}
            onClick={() => showDiscussions(!discussions)}
          >
            <MessageSquare />
          </button>
        )}
        <button
          type="button"
          title={tree ? "平铺显示" : "树形显示"}
          aria-label={tree ? "平铺显示" : "树形显示"}
          onClick={() => mode(!tree)}
        >
          {tree ? <List /> : <FolderTree />}
        </button>
        <button
          type="button"
          title="仅看未审阅"
          aria-label="仅看未审阅"
          aria-pressed={only}
          onClick={() => filter(!only)}
        >
          <Filter />
        </button>
      </div>
      <div className="rw-file-search">
        <Search size={15} aria-hidden="true" />
        <input
          placeholder="筛选文件"
          aria-label="筛选文件"
          value={pathQuery}
          onChange={(event) => setPathQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && pathQuery) {
              event.stopPropagation();
              setPathQuery("");
            }
            if (event.key === "Enter" && searching && visible.length) {
              event.preventDefault();
              changeFile(visible[0]);
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const results = event.currentTarget
                .closest(".files")
                ?.querySelectorAll<HTMLButtonElement>(".file button");
              if (!results?.length) return;
              event.preventDefault();
              results[event.key === "ArrowUp" ? results.length - 1 : 0].focus();
            }
          }}
        />
        {pathQuery && (
          <button
            type="button"
            title="清除文件筛选"
            aria-label="清除文件筛选"
            onClick={() => setPathQuery("")}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="caption row rw-file-progress">
        <CheckCheck aria-hidden="true" />
        <span>
          {n} / {v.files.length} 已审阅
        </span>
        <span className="grow" />
        <Counts files={v.files} />
      </div>
      <progress aria-label="文件审阅进度" max={v.files.length || 1} value={n} />
      <div className="rw-file-step row">
        <span className="grow" aria-live="polite">
          {searching || only || matchingThreads
            ? files.length + " 个匹配"
            : v.files.length + " 个文件"}
        </span>
        <button
          type="button"
          title="上一个文件"
          aria-label="上一个文件"
          disabled={!previous}
          onClick={() => changeFile(previous)}
        >
          <ChevronUp size={15} />
        </button>
        <button
          type="button"
          title="下一个文件"
          aria-label="下一个文件"
          disabled={!next}
          onClick={() => changeFile(next)}
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="scroll grow" ref={listRef}>
        {groups.map(({ stage, rows, dirs }) => (
          <div key={stage}>
            <h5>
              {stage} · {rows.length}
            </h5>
            {dirs ? branch(dirs, stage) : rows.map((f) => row(f))}
          </div>
        ))}
        {!files.length && (
          <p className="caption">
            {searching || matchingThreads
              ? "没有匹配的文件"
              : only
                ? "没有待审阅的文件"
                : "没有变更文件"}
          </p>
        )}
      </div>
    </div>
  );
}
