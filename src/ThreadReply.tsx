import { useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { call, key } from "./bridge";
import { ReviewDialog } from "./ReviewDialog";
import type { ReplyPreview } from "./inline-replies";
import type { RemoteComment } from "./remote-review";

export function ThreadReply({
  comment,
  session,
  replied,
}: {
  comment: RemoteComment;
  session: string;
  replied: () => Promise<void>;
}) {
  const [body, write] = useState<string>();
  const [preview, setPreview] = useState<ReplyPreview>();
  const [busy, setBusy] = useState(false);
  const [feedback, report] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run() {
    if (busy || !body?.trim()) return;
    setBusy(true);
    report("");
    try {
      if (!preview) {
        const draft = await call<ReplyPreview>("reply_prepare", {
          key,
          session,
          root: comment.anchor!.id,
          body,
        });
        if (
          draft.body !== body ||
          draft.root !== comment.anchor!.id ||
          draft.sha !== comment.anchor!.sha
        )
          throw Error("讨论已变化，请刷新");
        setPreview(draft);
        return;
      }
      const ok = await call<boolean>("reply_confirm", {
        key,
        session,
        ticket: preview.ticket,
      });
      if (ok !== true)
        throw Error("请在 GitHub 核对回复是否已发布，勿重复提交。");
      if (!mounted.current) return;
      write(undefined);
      setPreview(undefined);
      report("已回复到 GitHub");
      try {
        await replied();
      } catch {
        report("已发布，刷新后查看回复。");
      }
    } catch (e) {
      setPreview(undefined);
      report(e instanceof Error ? e.message : "操作失败，请刷新核对。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rw-thread-reply">
      {body === undefined ? (
        <button
          className="soft"
          onClick={() => {
            write("");
            report("");
          }}
        >
          回复 @{comment.author}
        </button>
      ) : (
        <>
          <textarea
            aria-label={"回复 @" + comment.author}
            placeholder="回复这条 GitHub 讨论…"
            autoFocus
            disabled={busy || !!preview}
            maxLength={10000}
            value={body}
            onChange={(e) => write(e.target.value)}
          />
          <div className="row wrap">
            <span className="caption grow">仅回复此讨论，不提交审查草稿</span>
            <button
              disabled={busy || !!preview}
              onClick={() => {
                write(undefined);
                report("");
              }}
            >
              取消
            </button>
            <button
              className="soft"
              disabled={busy || !!preview || !body.trim()}
              onClick={run}
            >
              预览回复
            </button>
          </div>
        </>
      )}
      {feedback && <p aria-live="polite">{feedback}</p>}
      {preview &&
        createPortal(
          <ReviewDialog
            screen="confirm"
            busy={busy}
            close={() => setPreview(undefined)}
          >
            <h3 id="review-dialog-title">确认回复 GitHub 讨论</h3>
            <div className="rw-reply-preview scroll">
              <strong>
                @{preview.viewer} · {preview.url}
              </strong>
              <p>
                {preview.location} · {preview.sha.slice(0, 12)}
              </p>
              <strong>原评论 · @{preview.author}</strong>
              <p>{preview.original}</p>
              <strong>回复内容（此 PR 的读者可见）</strong>
              <p>{preview.body}</p>
            </div>
            <div className="row">
              <span className="grow" />
              <button
                disabled={busy}
                data-dialog-safe-focus
                onClick={() => setPreview(undefined)}
              >
                返回编辑
              </button>
              <button className="primary" disabled={busy} onClick={run}>
                {busy ? "发布中…" : "确认回复"}
              </button>
            </div>
          </ReviewDialog>,
          document.body,
        )}
    </div>
  );
}
