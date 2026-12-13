import { useState, type ReactNode } from "react";
import { CheckCircle2, RotateCcw, MessageSquarePlus, Wrench } from "lucide-react";
import { call, key } from "../bridge";
import { threadLocation, type RemoteComment } from "../remote-review";
import { ThreadReply } from "../ThreadReply";
import { RichCommentBody } from "./FindingCard";

const REACTION_EMOJI: Record<string, string> = {
  "+1": "👍",
  "-1": "👎",
  laugh: "😄",
  confused: "😕",
  heart: "❤️",
  hooray: "🎉",
  rocket: "🚀",
  eyes: "👀",
};

export function InlineThread({
  comment,
  session,
  canResolve,
  canReply,
  originalCode,
  renderMarkdown,
  onChanged,
  onAskChat,
}: {
  comment: RemoteComment;
  session?: string;
  canResolve: boolean;
  canReply: boolean;
  originalCode?: string;
  renderMarkdown: (md: string) => ReactNode;
  onChanged?: () => Promise<void>;
  onAskChat?: (prompt: string) => void;
}) {
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState("");
  const resolved = comment.anchor?.resolved === true;
  const threadId = comment.anchor?.threadId;

  async function toggleResolve() {
    if (!session || !threadId || resolving) return;
    setResolving(true);
    setResolveError("");
    try {
      await call("thread_resolve", {
        key,
        session,
        threadId,
        resolve: !resolved,
      });
      await onChanged?.();
    } catch (e) {
      setResolveError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setResolving(false);
    }
  }

  function sendToChat(fixMode: boolean) {
    if (!onAskChat) return;
    const loc = threadLocation(comment);
    const lines = [
      fixMode
        ? `请根据以下 GitHub 审查意见修改代码：${loc}`
        : `请解释或分析以下 GitHub 行内讨论：${loc}`,
      `@${comment.author}: ${comment.body}`,
      ...(comment.replies || []).map((r) => `@${r.author}: ${r.body}`),
    ];
    onAskChat(lines.join("\n\n"));
  }

  return (
    <details
      tabIndex={-1}
      className="remote-thread"
      id={"remote-" + comment.anchor!.id}
    >
      <summary>
        <strong>{comment.author}</strong> · GitHub · {threadLocation(comment)}
        {comment.anchor!.resolved == null
          ? ""
          : resolved
            ? " · 已解决"
            : " · 未解决"}
        {comment.replies?.length
          ? " · " + comment.replies.length + " 条回复"
          : ""}
        <span>{comment.body.slice(0, 120)}</span>
      </summary>
      <div style={{ marginTop: 8 }}>
        <RichCommentBody
          body={comment.body}
          original={originalCode}
          renderMarkdown={renderMarkdown}
        />
      </div>
      {!!comment.reactions?.length && (
        <div className="rw-reactions" aria-label="表情回应">
          {comment.reactions.map((r) => (
            <span className="rw-reaction-chip" key={r.content}>
              <span>{REACTION_EMOJI[r.content] || r.content}</span>
              <span>{r.count}</span>
            </span>
          ))}
        </div>
      )}
      {comment.replies?.map((reply, index) => (
        <div key={index} className="remote-reply">
          <strong>{reply.author}</strong>
          <div style={{ marginTop: 4 }}>
            <RichCommentBody
              body={reply.body}
              original={originalCode}
              renderMarkdown={renderMarkdown}
            />
          </div>
        </div>
      ))}
      <div className="rw-thread-actions">
        {canResolve && session && threadId && (
          <button
            type="button"
            className="soft"
            disabled={resolving}
            onClick={toggleResolve}
          >
            {resolved ? <RotateCcw size={13} /> : <CheckCircle2 size={13} />}
            {resolving ? "处理中…" : resolved ? "重开讨论" : "标记已解决"}
          </button>
        )}
        {onAskChat && (
          <>
            <button
              type="button"
              onClick={() => sendToChat(false)}
              title="将此行内讨论添加到对话"
            >
              <MessageSquarePlus size={13} />
              加入对话
            </button>
            {!resolved && (
              <button
                type="button"
                onClick={() => sendToChat(true)}
                title="让 AI 根据此讨论给出修复方案"
              >
                <Wrench size={13} />
                修复
              </button>
            )}
          </>
        )}
      </div>
      {resolveError && (
        <p className="red" style={{ marginTop: 6, fontSize: 12 }}>
          {resolveError}
        </p>
      )}
      {canReply && session && threadId && !resolved && onChanged && (
        <ThreadReply
          key={session + comment.anchor!.id}
          comment={comment}
          session={session}
          replied={onChanged}
        />
      )}
    </details>
  );
}
