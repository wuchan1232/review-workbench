import { useState, useEffect } from "react";
import Markdown from "react-markdown";
import {
  CircleCheck,
  CircleX,
  Clock,
  Tag,
  ArrowRight,
  Plus,
  Pencil,
  ListFilter,
  ChevronRight,
  ChevronDown,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestClosed,
  GitPullRequest,
  ExternalLink,
  Sparkles,
  Copy,
  MessageSquarePlus,
} from "lucide-react";
import { app } from "./bridge";
import { MetadataDialog, type EditorKind } from "./MetadataDialog";
import { bad, checkDraft, conflictDraft, elapsed, runningStart } from "./checks";
import "./checks.css";
import type { Pull, Extra, ReviewFinding } from "./types";
import { hasTarget, threadLocation, type RemoteComment } from "./remote-review";
import { RichCommentBody } from "./components/FindingCard";

export function time(t: string) {
  if (!t) return "";
  const m = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60000));
  return m < 1
    ? "刚刚"
    : m < 60
      ? m + " 分钟前"
      : m < 1440
        ? Math.floor(m / 60) + " 小时前"
        : m < 43200
          ? Math.floor(m / 1440) + " 天前"
          : new Date(t).toLocaleDateString();
}
export function Avatar({ name }: { name: string }) {
  return <span className="avatar">{name[0]?.toUpperCase()}</span>;
}
export function go(url: string) {
  if (/^https:\/\//.test(url) && app.getHostCapabilities()?.openLinks)
    return app.openLink({ url });
}

const CODE_REF_RE = /^([^\s:]+\.[a-z0-9]{1,12}):(\d+)(?:-(\d+))?$/i;

export function renderMarkdown(
  body: string,
  onJumpLocation?: (path: string, line: number) => void,
) {
  return (
    <Markdown
      skipHtml
      components={{
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ href, children }) =>
          href?.startsWith("https://") &&
          app.getHostCapabilities()?.openLinks ? (
            <button className="link" title={href} onClick={() => go(href)}>
              {children}
              <ExternalLink />
            </button>
          ) : (
            <span>{children}</span>
          ),
        code: ({ children, className }) => {
          const text = String(children ?? "").trim();
          const m = !className && onJumpLocation ? CODE_REF_RE.exec(text) : null;
          if (m) {
            return (
              <button
                type="button"
                className="rw-code-ref"
                title={"跳转到 " + m[1] + " 第 " + m[2] + " 行"}
                onClick={() => onJumpLocation!(m[1], Number(m[2]))}
              >
                {text}
              </button>
            );
          }
          return <code className={className}>{children}</code>;
        },
      }}
    >
      {body}
    </Markdown>
  );
}

// Failure, pending, cancellation, neutral, skipped, unknown, pass.
// Don't turn "skipped" into a pass or "unrecognized" into a running job.
function checkGroup(state: string) {
  if (state === "cancelled" || state === "canceled") return 2;
  if (bad(state)) return 0;
  if (
    [
      "pending",
      "queued",
      "in_progress",
      "running",
      "requested",
      "waiting",
      "expected",
    ].includes(state)
  )
    return 1;
  if (state === "neutral") return 3;
  if (state === "skipped") return 4;
  if (state === "success") return 6;
  return 5;
}
function checkStatus(state: string) {
  if (state === "in_progress" || state === "running") return "运行中";
  if (state === "timed_out") return "超时";
  if (state === "action_required") return "需要操作";
  return ["未通过", "等待中", "已取消", "中性", "已跳过", "未知", "已通过"][
    checkGroup(state)
  ];
}
function RunningTime({ start }: { start: number }) {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    const tick = window.setInterval(() => update(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return (
    <span role="timer" title="按上次获取的检查状态计时，刷新以核对最新结果">
      {elapsed(start, now)}
    </span>
  );
}

export function CheckLabel({ info }: { info?: Extra }) {
  if (!info)
    return (
      <span className="row caption">
        <Clock />
        检查加载中…
      </span>
    );
  const groups = info.checks.map((c) => checkGroup(c.state));
  const failed = groups.filter((g) => g === 0).length;
  const waiting = groups.filter((g) => g === 1).length;
  const canceled = groups.filter((g) => g === 2).length;
  if (failed)
    return (
      <span className="row">
        <CircleX className="red" />
        {failed} 项检查未通过
      </span>
    );
  if (waiting) {
    const running = info.checks.filter((c) =>
      ["in_progress", "running"].includes(c.state),
    );
    const starts = running.map(runningStart).filter(Number.isFinite);
    return (
      <span className="row">
        <Clock />
        {running.length > 0 && (
          <>
            {running.length} 项检查进行中
            {starts.length === running.length ? (
              <>
                {starts.length > 1 && "最长"}
                <RunningTime start={Math.min(...starts)} />
              </>
            ) : (
              "（起始时间不全）"
            )}
          </>
        )}
        {waiting > running.length && (
          <span>{waiting - running.length} 项检查等待中</span>
        )}
      </span>
    );
  }
  if (
    info.checksPartial ??
    info.warnings.some((x) => /检查|提交状态|部分/.test(x))
  )
    return <>检查信息不全</>;
  if (canceled) return <>{canceled} 项检查已取消</>;
  if (groups.includes(5)) return <>部分检查状态未知</>;
  if (groups.includes(3) || groups.includes(4)) {
    const passed = groups.filter((g) => g === 6).length;
    const skipped = groups.filter((g) => g === 4).length;
    const neutral = groups.filter((g) => g === 3).length;
    return (
      <>
        {[
          passed && passed + " 项通过",
          skipped && skipped + " 项跳过",
          neutral && neutral + " 项中性",
        ]
          .filter(Boolean)
          .join(" · ")}
      </>
    );
  }
  return info.checks.length ? (
    <span className="row">
      <CircleCheck className="green" />
      {info.checks.length} 项检查通过
    </span>
  ) : (
    <>未报告检查</>
  );
}

const REVIEWER_STATE_TEXT: Record<string, string> = {
  APPROVED: "已批准",
  CHANGES_REQUESTED: "请求更改",
  COMMENTED: "已评论",
  PENDING: "等待审查",
  DISMISSED: "已撤销",
};

export function Overview({
  session,
  onMetadataChanged,
  related,
  onRemoteJump,
  findings = [],
  onJumpFinding,
  onAskChat,
  onCopy,
  pr,
  info,
  value,
  write,
  submit,
  fix,
  canWrite,
  pending = false,
}: {
  session?: string;
  onMetadataChanged?: () => void;
  related?: React.ReactNode;
  canWrite: boolean;
  onRemoteJump?: (comment: RemoteComment) => void;
  findings?: ReviewFinding[];
  onJumpFinding?: (finding: ReviewFinding) => void;
  onAskChat?: (prompt: string) => void;
  onCopy?: (value: string, label: string) => void;
  pending?: boolean;
  pr: Pull;
  info?: Extra;
  value: string;
  write: (s: string) => void;
  submit: () => void;
  fix: (s: string) => void;
}) {
  const failed =
    info?.checks.filter(
      (c) => checkGroup(c.state) === 0 && (!c.sha || c.sha === pr.sha),
    ) || [];
  const [filter, choose] = useState("全部动态");
  const [showChecks, setShowChecks] = useState(false);
  const [editor, openEditor] = useState<EditorKind>();
  const editable = !!session && !!onMetadataChanged && !pending && canWrite;
  const canChangeState =
    editable ||
    (!!session &&
      !!onMetadataChanged &&
      !pending &&
      pr.auth &&
      !!pr.viewer &&
      pr.state === "已关闭");
  const external = !!app.getHostCapabilities()?.openLinks;
  const state =
    pr.state === "已打开"
      ? "open"
      : pr.state === "已合并"
        ? "merged"
        : pr.state === "已关闭"
          ? "closed"
          : "draft";
  const changes: {
    time: string;
    type: string;
    isHuman?: boolean;
    node: React.ReactNode;
  }[] = [];
  if (pr.created)
    changes.push({
      time: pr.created,
      type: "事件",
      node: (
        <div className="event row">
          <GitPullRequest className="green" />
          <span>{pr.author} 打开了此 Pull Request</span>
          <small>{time(pr.created)}</small>
        </div>
      ),
    });
  for (const c of info?.commits || [])
    changes.push({
      time: c.time,
      type: "提交",
      node: (
        <div className="event row">
          <GitCommitHorizontal />
          <span className="cut" title={c.title}>
            {c.title}
          </span>
          <small>{time(c.time)}</small>
          <span className="grow" />
          {external ? (
            <button
              title="在 GitHub 查看提交"
              onClick={() => go(pr.url + "/commits/" + c.sha)}
            >
              <code>{c.sha.slice(0, 7)}</code>
            </button>
          ) : (
            <code>{c.sha.slice(0, 7)}</code>
          )}
          <Avatar name={c.author} />
        </div>
      ),
    });
  const older: React.ReactNode[] = [];
  for (const c of info?.comments || []) {
    const outdated = c.anchor?.status === "outdated";
    const unverified =
      c.anchor && c.anchor.status !== "file" && !hasTarget(c, pr.sha);
    const isBot = /\[bot\]$|^coderabbitai$|^chatgpt-codex/i.test(c.author);
    const thread = c.anchor && (
      <section key={c.anchor.id} className="thread">
        <div className="row wrap">
          <Avatar name={c.author} />
          <strong>{c.author}</strong>
          <span className="caption">
            {time(c.time)} · GitHub
            {c.anchor.resolved == null
              ? ""
              : c.anchor.resolved
                ? " · 已解决"
                : " · 未解决"}
          </span>
          <span className="grow" />
          {onAskChat && !pending && (
            <button
              type="button"
              className="soft"
              style={{ fontSize: 11, padding: "2px 7px" }}
              onClick={() =>
                onAskChat(
                  `请分析以下行内讨论：${threadLocation(c)}\n\n@${c.author}: ${c.body}`,
                )
              }
            >
              <MessageSquarePlus size={12} />
              加入对话
            </button>
          )}
        </div>
        {hasTarget(c, pr.sha) && onRemoteJump && !pending ? (
          <button
            className="remote-jump"
            title="在更改中定位讨论"
            onClick={() => onRemoteJump(c)}
          >
            {threadLocation(c)} <ArrowRight />
          </button>
        ) : (
          <div className="caption remote-label">
            {threadLocation(c)}
            {outdated
              ? " · 已过期"
              : unverified
                ? " · 位置未核实"
                : c.anchor.status === "file"
                  ? " · 文件级"
                  : ""}
            {(c.anchor.originalSha || c.anchor.sha) &&
              " · " + (c.anchor.originalSha || c.anchor.sha)!.slice(0, 7)}
          </div>
        )}
        <RichCommentBody
          body={c.body}
          renderMarkdown={(md) => renderMarkdown(md)}
        />
        {c.replies?.map((reply, i) => (
          <div className="remote-reply" key={i}>
            <strong>{reply.author}</strong>{" "}
            <span className="caption">{time(reply.time)}</span>
            <RichCommentBody
              body={reply.body}
              renderMarkdown={(md) => renderMarkdown(md)}
            />
          </div>
        ))}
      </section>
    );
    if (unverified) {
      older.push(thread);
      continue;
    }
    changes.push({
      time: c.time,
      type: c.state ? "审查" : "评论",
      isHuman: !isBot,
      node: thread || (
        <section className="thread">
          <div className="row wrap">
            <Avatar name={c.author} />
            <strong>{c.author}</strong>
            <span className="caption">
              {(
                {
                  APPROVED: "已批准",
                  CHANGES_REQUESTED: "请求更改",
                  COMMENTED: "已评论",
                  DISMISSED: "已撤销",
                } as Record<string, string>
              )[c.state || ""] || c.state}{" "}
              {time(c.time)}
            </span>
          </div>
          {c.path && (
            <code>
              {c.path} {c.line}
            </code>
          )}
          {c.body && <div className="prose">{renderMarkdown(c.body)}</div>}
        </section>
      ),
    });
  }
  const rows = changes
    .filter((c) => {
      if (filter === "全部动态") return true;
      if (filter === "全部评论") return c.type === "评论" || c.type === "审查";
      if (filter === "人工评论")
        return (c.type === "评论" || c.type === "审查") && c.isHuman;
      return filter === c.type;
    })
    .sort((a, b) => a.time.localeCompare(b.time));

  const reviewerStates = info?.reviewerStates;
  const hasReviewerItems = !!(
    reviewerStates?.length || pr.reviewers?.length
  );

  return (
    <article>
      {editor && session && canChangeState && (
        <MetadataDialog
          key={session + editor}
          pr={pr}
          session={session}
          kind={editor}
          renderBody={(md) => renderMarkdown(md)}
          close={() => openEditor(undefined)}
          saved={() => {
            openEditor(undefined);
            onMetadataChanged?.();
          }}
        />
      )}
      <div className="row caption wrap">
        <span className={"badge " + state}>
          {state === "merged" ? (
            <GitMerge />
          ) : state === "closed" ? (
            <GitPullRequestClosed />
          ) : (
            <GitPullRequest />
          )}
          {pr.state}
          {canChangeState && (
            <button
              aria-label="PR 状态菜单"
              title="更改 PR 状态"
              className="meta-edit"
              onClick={() => openEditor("state")}
            >
              <ChevronDown />
            </button>
          )}
        </span>
        {onCopy ? (
          <button
            type="button"
            className="rw-toolbar-btn"
            style={{ padding: "2px 6px" }}
            title={"点击复制 #" + pr.url.split("/").at(-1)}
            onClick={() =>
              onCopy(
                pr.url.split("/")[4] + "#" + pr.url.split("/").at(-1),
                " PR 编号",
              )
            }
          >
            {pr.url.split("/")[4]} #{pr.url.split("/").at(-1)}
            <Copy size={11} />
          </button>
        ) : (
          <span title={pr.url}>
            {pr.url.split("/")[4]} #{pr.url.split("/").at(-1)}
          </span>
        )}
      </div>
      <div className="meta-title">
        <h1>{pr.title}</h1>
        {editable && (
          <button
            title="编辑 PR 标题"
            aria-label="编辑 PR 标题"
            className="meta-edit"
            onClick={() => openEditor("title")}
          >
            <Pencil />
          </button>
        )}
      </div>
      <div className="row caption wrap author">
        <Avatar name={pr.author} />
        <strong>{pr.author}</strong> {time(pr.created || pr.time)}{" "}
        <span>·</span>
        <span className="row">
          <button
            type="button"
            className="rw-toolbar-btn"
            style={{ padding: "1px 5px" }}
            title={"复制源分支 " + pr.head}
            onClick={() => onCopy?.(pr.head, "分支名")}
          >
            {pr.head}
          </button>
          <ArrowRight />
          <button
            type="button"
            className="rw-toolbar-btn"
            style={{ padding: "1px 5px" }}
            title={"复制目标分支 " + pr.base}
            onClick={() => onCopy?.(pr.base, "分支名")}
          >
            {pr.base}
          </button>
        </span>
      </div>
      <section className="panel">
        {hasReviewerItems ? (
          <div className="row wrap">
            <GitPullRequest />
            <div className="row wrap grow" style={{ gap: 6 }}>
              {reviewerStates?.length
                ? reviewerStates.map((r) => (
                    <span
                      key={r.login}
                      className="rw-reviewer-chip"
                      data-state={r.state}
                      title={
                        r.outdated
                          ? "基于旧版本提交的审查"
                          : REVIEWER_STATE_TEXT[r.state]
                      }
                    >
                      <span>@{r.login}</span>
                      <small>
                        {r.outdated && r.state === "APPROVED"
                          ? "旧版本已批准"
                          : REVIEWER_STATE_TEXT[r.state] || r.state}
                      </small>
                    </span>
                  ))
                : pr.reviewers!.join("、")}
            </div>
            {editable && (
              <button
                className="soft icon"
                title="请求审查"
                onClick={() => openEditor("reviewer")}
              >
                <Plus />
              </button>
            )}
          </div>
        ) : (editable || (pr.auth && (external || pending))) &&
          !["已关闭", "已合并"].includes(pr.state) ? (
          <div className="row">
            <button
              className="inline-action"
              disabled={pending}
              title={editable ? "请求审查" : "前往 GitHub 请求审查"}
              onClick={() => (editable ? openEditor("reviewer") : go(pr.url))}
            >
              <Plus />
              请求审查
            </button>
          </div>
        ) : (
          <div className="row caption">
            <GitPullRequest />
            未指定审查人
          </div>
        )}
        {pr.hasConflicts && (
          <div className="row checks">
            <CircleX className="red" />
            <span className="grow">分支存在合并冲突</span>
            <button
              className="soft"
              disabled={pending}
              title="准备只读分析草稿，不会修改分支"
              onClick={() => fix(conflictDraft(pr))}
            >
              分析冲突 <ChevronRight />
            </button>
          </div>
        )}
        <div className="row checks">
          <details
            className="grow"
            onToggle={(e) => setShowChecks(e.currentTarget.open)}
          >
            <summary>
              <CheckLabel info={info} />
              {!!info?.checks.length && <ChevronDown />}
            </summary>
            {info?.checks
              .slice()
              .sort((a, b) => checkGroup(a.state) - checkGroup(b.state))
              .map((c, i) => (
                <div
                  className="row caption check"
                  key={c.id ? c.kind + ":" + c.id : c.name + ":" + i}
                >
                  <span className="grow check-name">
                    {c.name}
                    <small>
                      {c.id &&
                        (c.kind === "status" ? "状态 #" : "检查 #") +
                          c.id +
                          " · "}
                      <code title={c.sha || pr.sha}>
                        {(c.sha || pr.sha).slice(0, 8)}
                      </code>
                    </small>
                  </span>
                  <span
                    title={c.state}
                    className={
                      checkGroup(c.state) === 0
                        ? "red"
                        : c.state === "success"
                          ? "green"
                          : ""
                    }
                  >
                    {checkStatus(c.state)}
                    {showChecks &&
                      ["in_progress", "running"].includes(c.state) &&
                      (Number.isFinite(runningStart(c)) ? (
                        <>
                          {" "}
                          <RunningTime start={runningStart(c)} />
                        </>
                      ) : (
                        "（未报告开始时间）"
                      ))}
                  </span>
                  {external && c.url && (
                    <button
                      title={"在 GitHub 查看检查详情：" + c.name}
                      onClick={() => go(c.url!)}
                    >
                      <ExternalLink />
                    </button>
                  )}
                  {checkGroup(c.state) === 0 && (
                    <button
                      className="soft"
                      title={"只分析此项：" + c.name}
                      disabled={pending || (!!c.sha && c.sha !== pr.sha)}
                      onClick={() =>
                        fix(checkDraft(pr, [c], info.checksPartial))
                      }
                    >
                      分析
                    </button>
                  )}
                </div>
              ))}
          </details>
          {failed.length > 0 && (
            <button
              className="soft"
              disabled={pending}
              title="准备给 Agent 的修复要求"
              onClick={() => fix(checkDraft(pr, failed, info?.checksPartial))}
            >
              {failed.length > 1 ? "分析失败项" : "分析失败原因"}
              <ChevronRight />
            </button>
          )}
        </div>
        <div className="row caption wrap">
          <Tag />
          <div className="row wrap grow" style={{ gap: 6 }}>
            {pr.labelDetails?.length ? (
              pr.labelDetails.map((l) => (
                <span
                  key={l.name}
                  className="rw-label-chip"
                  title={l.description || l.name}
                >
                  {l.color && (
                    <span
                      className="rw-label-dot"
                      style={{ background: "#" + l.color }}
                    />
                  )}
                  {l.name}
                </span>
              ))
            ) : pr.labels.length ? (
              pr.labels.join(" · ")
            ) : (
              "无标签"
            )}
          </div>
          {(editable || (pr.auth && external)) &&
            !["已关闭", "已合并"].includes(pr.state) && (
              <button
                className="soft icon"
                disabled={pending}
                title={editable ? "管理标签" : "前往 GitHub 管理标签"}
                onClick={() => (editable ? openEditor("labels") : go(pr.url))}
              >
                <Plus />
              </button>
            )}
        </div>
      </section>

      {findings.length > 0 && (
        <section className="rw-findings-summary" aria-label="AI 审查发现">
          <div className="row wrap">
            <Sparkles size={15} style={{ color: "var(--gold)" }} />
            <strong className="grow">
              AI 审查发现 · {findings.length} 项
            </strong>
            {(["P0", "P1", "P2", "P3"] as const).map((sev) => {
              const count = findings.filter((f) => f.severity === sev).length;
              return count ? (
                <span key={sev} className={"rw-sev " + sev}>
                  {sev} · {count}
                </span>
              ) : null;
            })}
          </div>
          <ul>
            {findings.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => onJumpFinding?.(f)}
                  title={"在更改中查看 " + f.path + ":" + f.line}
                >
                  <span className={"rw-sev " + f.severity}>{f.severity}</span>
                  <span className="cut grow">{f.title}</span>
                  <small>
                    {f.path}:{f.line}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {related}
      {!!info?.warnings.length && (
        <p className="caption">{info.warnings.join(" · ")}</p>
      )}
      {editable && (
        <button
          title="编辑 PR 说明"
          aria-label="编辑 PR 说明"
          className="meta-edit meta-desc"
          onClick={() => openEditor("body")}
        >
          <Pencil />
        </button>
      )}
      <div className="prose">{renderMarkdown(pr.body || "暂无说明")}</div>
      <hr />
      <div className="activity-head row">
        <h3 className="grow">活动</h3>
        <label className="row">
          <ListFilter />
          {filter}
          <select
            aria-label="活动筛选"
            value={filter}
            onChange={(e) => choose(e.target.value)}
          >
            {[
              "全部动态",
              "全部评论",
              "人工评论",
              "提交",
              "评论",
              "审查",
              "事件",
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      </div>
      {rows.map((c, i) => (
        <div key={i}>{c.node}</div>
      ))}
      {older.length > 0 &&
        ["全部动态", "全部评论", "人工评论", "评论"].includes(filter) && (
          <details className="remote-archive">
            <summary>旧版本或位置未核实的讨论 · {older.length}</summary>
            {older}
          </details>
        )}
      {!info ? (
        <div className="bars" aria-label="读取活动">
          <i className="skeleton" style={{ width: "82%" }} />
          <i className="skeleton" style={{ width: "72%" }} />
        </div>
      ) : (
        !rows.length &&
        !(
          older.length &&
          ["全部动态", "全部评论", "人工评论", "评论"].includes(filter)
        ) && <p className="caption">暂无动态</p>
      )}
      {canWrite && (
        <div className="discussion row">
          <Avatar name={pr.viewer || ""} />
          <textarea
            rows={1}
            className="grow"
            placeholder="留下评论"
            aria-label="在 GitHub 留下公开评论"
            maxLength={16000}
            value={value}
            onChange={(e) => write(e.target.value)}
          />
          <button
            className="primary"
            title="预览 GitHub 评论"
            disabled={!value.trim()}
            onClick={submit}
          >
            评论
          </button>
        </div>
      )}
    </article>
  );
}
