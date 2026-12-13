import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, X } from "lucide-react";
import { call, key } from "./bridge";
import type { Pull } from "./types";
import type { LabelCatalog, MetadataChange, MetadataPreview } from "./metadata";
import "./metadata.css";

const titles = {
  title: "编辑 PR 标题",
  body: "编辑 PR 说明",
  reviewer: "请求审查",
  labels: "管理标签",
  state: "更改 PR 状态",
};
export type EditorKind = keyof typeof titles;

export function MetadataDialog({
  pr,
  session,
  kind,
  close,
  saved,
  renderBody,
}: {
  pr: Pull;
  session: string;
  kind: EditorKind;
  close: () => void;
  saved: () => void;
  renderBody: (value: string) => React.ReactNode;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [value, edit] = useState(
    kind === "title" ? pr.title : kind === "body" ? pr.body : "",
  );
  const [catalog, setCatalog] = useState<LabelCatalog>();
  const [selected, select] = useState<MetadataChange>();
  const [preview, show] = useState<MetadataPreview>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [verify, uncertain] = useState(false);
  const [retry, retryCatalog] = useState(0);
  const [reading, read] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    const el = modal.current!;
    el.showModal();
    return () => {
      active.current = false;
      el.close();
    };
  }, []);
  useEffect(() => {
    const el = modal.current;
    if (!el || preview || reading) return;
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      "fieldset input,fieldset textarea",
    );
    input?.focus({ preventScroll: true });
    if (input && kind === "title")
      input.setSelectionRange(input.value.length, input.value.length);
  }, [kind, preview, reading]);
  useEffect(() => {
    if (kind !== "labels") return;
    let live = true;
    fail("");
    void call<LabelCatalog>("metadata_catalog", { key, session })
      .then((data) => {
        if (live) setCatalog(data);
      })
      .catch(() => {
        if (live) fail("标签目录读取失败，仍可移除已有标签。");
      });
    return () => {
      live = false;
    };
  }, [kind, session, retry]);
  const values = [
    ...new Set([...pr.labels, ...(catalog?.labels || [])]),
  ].filter((name) => name.toLowerCase().includes(value.toLowerCase()));
  const change: MetadataChange | undefined =
    kind === "title" || kind === "body"
      ? { kind, value }
      : kind === "reviewer"
        ? { kind, value: value.trim().replace(/^@/, "") }
        : selected;
  const valid =
    change &&
    (change.kind === "title"
      ? !!value.trim() && value.trim() !== pr.title
      : change.kind === "body"
        ? value !== pr.body
        : change.kind === "reviewer"
          ? /^[a-z\d][a-z\d-]{0,38}(?:_[a-z\d-]+)?$/i.test(change.value)
          : true);
  async function act() {
    if (!change || !valid || busy || verify) return;
    wait(true);
    fail("");
    try {
      if (preview) {
        const success = await call<boolean>(
          "metadata_confirm",
          { key, session, ticket: preview.ticket },
          () => active.current,
        );
        if (success !== true) throw Error("无法核实 GitHub 结果");
        if (active.current) saved();
      } else {
        const packet = await call<MetadataPreview>(
          "metadata_prepare",
          { key, session, change },
          () => active.current,
        );
        if (active.current) {
          show(packet);
          modal.current?.scrollTo(0, 0);
        }
      }
    } catch (e) {
      if (active.current) {
        fail(e instanceof Error ? e.message : "操作失败");
        if (preview) uncertain(true);
      }
    } finally {
      if (active.current) wait(false);
    }
  }
  return (
    <dialog
      ref={modal}
      className="dialog metadata-dialog"
      aria-label={titles[kind]}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget || busy) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const inside =
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        if (!inside) close();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="row">
        <strong className="grow">{preview?.summary || titles[kind]}</strong>
        <button title="关闭窗口" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      <div className="caption">
        @{pr.viewer} · {pr.url.split("/").slice(3, 5).join("/")} #
        {pr.url.split("/").at(-1)} · {pr.sha.slice(0, 8)}
      </div>
      {preview ? (
        <div className="meta-preview">
          <small>当前</small>
          <div>{preview.before || "（空）"}</div>
          <small>更改后</small>
          <div>{preview.after || "（空）"}</div>
          <p>确认后将写入 GitHub，可能触发仓库通知或自动化。</p>
        </div>
      ) : (
        <fieldset disabled={busy}>
          {kind === "title" && (
            <input
              aria-label="PR 标题"
              value={value}
              maxLength={256}
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.nativeEvent.isComposing ||
                  e.nativeEvent.keyCode === 229 ||
                  e.repeat
                )
                  return;
                e.preventDefault();
                void act();
              }}
              onChange={(e) => edit(e.target.value)}
            />
          )}
          {kind === "body" && (
            <>
              <div
                role="group"
                aria-label="说明编辑模式"
                className="meta-modes row"
              >
                <button aria-pressed={!reading} onClick={() => read(false)}>
                  编辑
                </button>
                <button aria-pressed={reading} onClick={() => read(true)}>
                  预览效果
                </button>
              </div>
              <textarea
                hidden={reading}
                aria-label="PR 说明"
                rows={10}
                value={value}
                maxLength={65536}
                onChange={(e) => edit(e.target.value)}
              />
              {reading && (
                <div
                  className="prose meta-markdown scroll"
                  tabIndex={0}
                  aria-label="说明预览"
                >
                  {value.trim() ? (
                    renderBody(value)
                  ) : (
                    <small>暂无可预览的说明</small>
                  )}
                </div>
              )}
            </>
          )}
          {kind === "reviewer" && (
            <>
              <input
                aria-label="审查人用户名"
                placeholder="GitHub 用户名，例如 @octocat"
                value={value}
                maxLength={80}
                onChange={(e) => edit(e.target.value)}
              />
              <small>预览时核对用户名。保留原有审查人，不会替换团队。</small>
            </>
          )}
          {kind === "labels" && (
            <>
              <input
                aria-label="搜索标签"
                placeholder="搜索标签"
                value={value}
                onChange={(e) => {
                  edit(e.target.value);
                  select(undefined);
                }}
              />
              <div className="meta-choices scroll">
                {values.map((name) => {
                  const added = pr.labels.includes(name);
                  return (
                    <button
                      key={name}
                      aria-pressed={
                        !!selected &&
                        "value" in selected &&
                        selected.value === name
                      }
                      onClick={() =>
                        select({
                          kind: added ? "labelRemove" : "labelAdd",
                          value: name,
                        })
                      }
                    >
                      {added ? <Check /> : <span />}
                      <span>{name}</span>
                      <small>{added ? "移除" : "添加"}</small>
                    </button>
                  );
                })}
              </div>
              {!catalog && !error && <small>正在读取标签…</small>}
              {!catalog && error && (
                <button
                  className="soft"
                  onClick={() => retryCatalog((x) => x + 1)}
                >
                  重新读取
                </button>
              )}
              {catalog && !values.length && <small>没有匹配的标签</small>}
              {catalog?.partial && (
                <small>目录最多显示 100 个标签，更多请在 GitHub 查看。</small>
              )}
            </>
          )}
          {kind === "state" && (
            <div className="meta-choices">
              {(pr.state === "已关闭"
                ? (["reopen"] as const)
                : ([pr.state === "草稿" ? "ready" : "draft", "close"] as const)
              ).map((action) => (
                <button
                  key={action}
                  aria-pressed={selected?.kind === action}
                  onClick={() => select({ kind: action })}
                >
                  {selected?.kind === action ? <Check /> : <span />}
                  <span>
                    {
                      {
                        ready: "标记为可审查",
                        draft: "转为草稿",
                        close: "关闭 PR",
                        reopen: "重新打开 PR",
                      }[action]
                    }
                  </span>
                  <ArrowRight />
                </button>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {error && (
        <div className="red" role="alert">
          {error}
        </div>
      )}
      <div className="row wrap">
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <span className="grow" />
        {preview && !verify && (
          <button
            disabled={busy}
            onClick={() => {
              show(undefined);
              fail("");
            }}
          >
            返回编辑
          </button>
        )}
        {verify ? (
          <button className="primary" onClick={saved}>
            刷新核对
          </button>
        ) : (
          <button
            className="primary"
            disabled={busy || !valid}
            onClick={() => void act()}
          >
            {busy ? "正在核对…" : preview ? "确认提交到 GitHub" : "预览更改"}
          </button>
        )}
      </div>
    </dialog>
  );
}
