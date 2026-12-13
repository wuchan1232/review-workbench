import {
  ArrowRight,
  ChevronDown,
  GitPullRequest,
  Github,
  Pin,
  Link2,
  Tag,
} from "lucide-react";
import { app } from "./bridge";
import { Avatar, time, go, renderMarkdown } from "./Pull";
import type { Summary, Pull } from "./types";
export type Opening = { item: Summary; full?: Pull; failed?: boolean };
export function Bars({ widths }: { widths: number[] }) {
  return (
    <div aria-hidden className="bars">
      {widths.map((width, i) => (
        <i className="skeleton" key={i} style={{ width: width + "%" }} />
      ))}
    </div>
  );
}
export function PendingHead({
  opening,
  detail,
  summary,
  copy,
}: {
  opening: Opening;
  detail: boolean;
  summary: (v: boolean) => void;
  copy: () => void;
}) {
  const p = opening.full;
  return (
    <>
      <div className="switch row">
        <button aria-pressed={detail} onClick={() => summary(true)}>
          摘要
        </button>
        <button aria-pressed={!detail} onClick={() => summary(false)}>
          更改
          {p && (
            <span className="stats">
              <em>+{p.plus}</em> <b>−{p.minus}</b>
            </span>
          )}
        </button>
      </div>
      <span className="grow" />
      <div className="quick row">
        <button disabled>
          <Pin />
        </button>
        <button title="复制 PR 链接" onClick={copy}>
          <Link2 />
        </button>
        {app.getHostCapabilities()?.openLinks && (
          <button title="在 GitHub 打开" onClick={() => go(opening.item.url)}>
            <Github />
          </button>
        )}
      </div>
      <div className="actions row">
        <button className="soft" disabled>
          审查
          <ChevronDown />
        </button>
        <button className="soft" disabled>
          {opening.failed ? "未完成" : p ? "正在核对…" : "正在读取…"}
        </button>
      </div>
    </>
  );
}
export function Preview({ opening }: { opening: Opening }) {
  const row = opening.item;
  const data = row.preview;
  const body = data?.body;
  return (
    <article>
      <div className="row caption wrap">
        {data?.state ? (
          <span
            className={
              "badge " +
              (data.state === "已打开"
                ? "open"
                : data.state === "已合并"
                  ? "merged"
                  : "draft")
            }
          >
            <GitPullRequest />
            {data.state}
          </span>
        ) : (
          <i className="skeleton status-placeholder" />
        )}
        <span title={row.url}>
          {row.url.split("/")[4]} #{row.url.split("/").at(-1)}
        </span>
      </div>
      {row.title ? <h1>{row.title}</h1> : <Bars widths={[76]} />}
      <div className="row caption wrap author">
        {row.author ? (
          <>
            <Avatar name={row.author} />
            <strong>{row.author}</strong>
            {time(data?.created || row.time)}
            <span>·</span>
          </>
        ) : (
          <i className="skeleton author-placeholder" />
        )}
        {data?.head && data.base ? (
          <span className="row">
            <span>{data.head}</span>
            <ArrowRight />
            <span>{data.base}</span>
          </span>
        ) : (
          <i className="skeleton branch-placeholder" />
        )}
      </div>
      <section className="panel">
        <div className="row">
          <GitPullRequest />
          <i className="skeleton author-placeholder" />
        </div>
        <div className="row">
          <i className="skeleton dot" />
          <i className="skeleton branch-placeholder" />
        </div>
        <div className="row caption">
          <Tag />
          {data?.labels ? (
            data.labels.join(" · ") || "无标签"
          ) : (
            <i className="skeleton author-placeholder" />
          )}
        </div>
      </section>
      {body !== undefined ? (
        <div className="prose">{renderMarkdown(body || "暂无说明")}</div>
      ) : (
        <Bars widths={[88, 70, 64, 98, 54]} />
      )}
      <hr />
      <h3>活动</h3>
      <Bars widths={[82, 71]} />
    </article>
  );
}
export function PendingDiff() {
  return (
    <div
      aria-busy="true"
      aria-label="读取变更"
      className="pending-diff grow scroll"
    >
      <Bars widths={[36, 85, 68, 54, 72, 52, 35, 75, 67, 46]} />
    </div>
  );
}
