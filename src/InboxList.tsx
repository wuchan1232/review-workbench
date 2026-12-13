import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { ChevronRight, GitPullRequest } from "lucide-react";
import { Avatar, time } from "./Pull";
import {
  sections,
  type Preferences,
  type Summary,
  type Section,
} from "./types";
import { samePR, uniquePRs, reference, searchInbox, sectionOrder, moveSection } from "./inbox";
import "./inbox.css";

type Props = {
  groups: Partial<Record<Section, Summary[]>>;
  prefs: Preferences;
  query: string;
  selected?: string;
  origin: string;
  folded: Section[];
  toggle: (key: Section) => void;
  open: (section: Section, item: Summary) => void;
  direct: (url: string) => void;
  current: ReactNode;
  currentChosen: boolean;
  signedIn: boolean;
  syncing: boolean;
  reorder: (order: Section[]) => void;
  remote?: { rows: Summary[]; pending: boolean; error: string; next?: number; incomplete: boolean; browse: () => void };
};

function LoadingRows({ compact }: { compact: boolean }) {
  return (
    <div
      className="inbox-pending"
      role="status"
      aria-label="正在加载 Pull Request"
    >
      {[72, 55].map((width) => (
        <div key={width} className={compact ? "dense" : ""} aria-hidden="true">
          {compact && <i className="skeleton dot" />}
          <div className="inbox-line">
            <i className="skeleton" style={{ width: width + "%" }} />
          </div>
          {compact ? (
            <i className="skeleton inbox-tail" />
          ) : (
            <div className="row">
              <i className="skeleton dot" />
              <i className="skeleton author-placeholder" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function InboxList({
  groups,
  prefs,
  query,
  selected,
  origin,
  folded,
  toggle,
  open,
  direct,
  current,
  currentChosen,
  signedIn,
  syncing,
  remote,
  reorder,
}: Props) {
  const [limits, setLimits] = useState<Partial<Record<Section, number>>>({});
  const [searchPage, moreResults] = useState({ query: "", limit: 20 });
  const searchLimit = searchPage.query === query ? searchPage.limit : 20;
  const pins = uniquePRs(groups.saved || []);
  const pinned = new Set(pins.map((x) => x.url.toLowerCase()));
  const drag = useRef<Section | undefined>(undefined);
  const [drop, setDrop] = useState<{key: Section; after: boolean}>();
  const order = sectionOrder(prefs.sectionOrder);
  function endDrag() {
    drag.current = undefined;
    setDrop(undefined);
  }
  function target(e: DragEvent<HTMLElement>, k: Section) {
    const from = drag.current;
    if (!from || from === k) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    return { key: k, after: e.clientY > rect.top + rect.height / 2 };
  }
  const enabled = order.filter((k) =>
    k === "saved"
      ? pins.length > 0
      : prefs.visible.includes(k) &&
        (signedIn || k === "current" || k === "recent"),
  );
  const rows = (k: Section) =>
    k === "saved"
      ? pins
      : uniquePRs(groups[k] || []).filter(
          (x) => !pinned.has(x.url.toLowerCase()),
        );
  // A PR may be present in multiple lists. Highlight only its clicked section,
  // falling back to the pinned or first visible copy after a filter change.
  function location(url?: string) {
    if (!url) return;
    const matches = enabled.filter(
      (k) => !folded.includes(k) && rows(k).some((p) => samePR(p.url, url)),
    );
    return matches.find((k) => k === origin) || matches[0];
  }
  const active = location(selected);
  function list(items: Summary[], section?: Section) {
    return (
      <div className={"choices" + (prefs.compact ? " compact" : "")}>
        {items.map((item) => {
          const current =
            samePR(item.url, selected) && (!section || section === active);
          return (
            <button
              key={item.url}
              title={item.title + " · " + item.url}
              aria-label={prefs.compact ? item.title : undefined}
              aria-description={prefs.compact ? item.author : undefined}
              className={current ? "selected" : ""}
              aria-current={current ? "true" : undefined}
              onClick={() =>
                open(section || location(item.url) || "recent", item)
              }
            >
              {prefs.compact && <Avatar name={item.author} />}
              <span>{item.title}</span>
              {!prefs.compact && (
                <small>
                  <Avatar name={item.author} />
                  <span className="cut">{item.author}</span> · {time(item.time)}
                </small>
              )}
            </button>
          );
        })}
      </div>
    );
  }
  if (query) {
    const url = reference(query);
    const local = searchInbox(query, [
      ...enabled.flatMap(rows),
      ...(groups.recent || []),
    ]);
    // The original keeps local hit order; the matching remote snapshot refreshes duplicates.
    const combined = new Map(local.map((row) => [row.url.toLowerCase(), row]));
    for (const row of remote?.rows || []) combined.set(row.url.toLowerCase(), row);
    const matches = [...combined.values()];
    const pending = remote?.pending ||
      (syncing && !matches.length && !url && !/^#?\d+$/.test(query));
    return (
      <section
        className="list-group"
        data-group="search"
        aria-label="搜索结果"
        aria-busy={pending}
      >
        {list(matches.slice(0, searchLimit))}
        {pending && !matches.length && <LoadingRows compact={prefs.compact} />}
        {!pending &&
          !remote?.error &&
          !matches.length &&
          (url ? (
            <button className="navitem" title={url} onClick={() => direct(url)}>
              <GitPullRequest />
              <span className="cut">
                打开{" "}
                {url.replace("https://github.com/", "").replace("/pull/", "#")}
              </span>
            </button>
          ) : (
            <div className="empty-list">
              {/^#?\d+$/.test(query)
                ? "请输入 仓库所有者/仓库名#编号 或粘贴 PR 链接"
                : "没有匹配的 PR"}
            </div>
          ))}
        {remote?.error && (
          <div className="empty-list" role="status">GitHub 搜索失败：{remote.error}</div>
        )}
        {remote?.incomplete && !remote.pending && !remote.error && (
          <div className="empty-list" role="status">GitHub 暂时只返回了部分结果</div>
        )}
        {remote && (remote.error || remote.pending && matches.length > 0 || remote.next && matches.length <= searchLimit) && (
          <button className="navitem" disabled={remote.pending} onClick={remote.browse}>
            {remote.pending ? "正在搜索 GitHub…" : remote.error ? "重试 GitHub 搜索" : "显示更多"}
          </button>
        )}
        {matches.length > searchLimit && (
          <button
            className="navitem"
            onClick={() => moreResults({ query, limit: searchLimit + 20 })}
          >
            显示更多
          </button>
        )}
      </section>
    );
  }
  return (
    <>
      {enabled.map((k) => {
        const items = rows(k);
        // Keep a newly pinned item alone in the pinned group. No blank duplicate heading.
        if (
          !items.length &&
          (k === "recent" || (groups[k]?.length && k !== "current"))
        )
          return null;
        const closed = folded.includes(k);
        const step = k === "recent" ? 5 : 10;
        const count = Math.max(
          limits[k] ?? step,
          active === k
            ? items.findIndex((x) => samePR(x.url, selected)) + 1
            : 0,
        );
        const pending = !groups[k] && syncing && !items.length;
        return (
          <section
            key={k}
            className="list-group"
            data-group={k}
            aria-busy={!closed && pending}
          >
            <button
              className="section-title"
              aria-expanded={!closed}
              draggable={enabled.length > 1}
              data-drop={drop?.key === k ? (drop.after ? "after" : "before") : undefined}
              onDragStart={(e) => {
                drag.current = k;
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-review-workbench-section", k);
              }}
              onDragOver={(e) => {
                const dest = target(e, k);
                if (dest) setDrop(old => old?.key === dest.key && old.after === dest.after ? old : dest);
                else if (drag.current) setDrop(undefined);
              }}
              onDragLeave={(e) => {
                if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
                  setDrop(old => old?.key === k ? undefined : old);
                }
              }}
              onDrop={(e) => {
                const from = drag.current;
                const dest = target(e, k);
                if (from && dest) reorder(moveSection(order, from, k, dest.after));
                endDrag();
              }}
              onDragEnd={endDrag}
              onClick={() => toggle(k)}
            >
              {sections[k]}
              <ChevronRight />
            </button>
            {!closed && (
              <>
                {k === "current" && current}
                {list(items.slice(0, count), k)}
                {items.length > count && (
                  <button
                    className="navitem"
                    onClick={() =>
                      setLimits((old) => ({ ...old, [k]: count + step }))
                    }
                  >
                    显示更多
                  </button>
                )}
                {!items.length &&
                  (k !== "current" || currentChosen) &&
                  (pending ? (
                    <LoadingRows compact={prefs.compact} />
                  ) : (
                    <div className="empty-list">没有 Pull Request</div>
                  ))}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
