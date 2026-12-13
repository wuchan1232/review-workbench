import {
  Sparkles,
  MessageSquarePlus,
  X,
  Wrench,
  Copy,
  Check,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { copyToClipboard } from "../copy";
import { parseSuggestions } from "../findings";
import type { ReviewFinding } from "../types";

export function SuggestionPreview({
  code,
  original,
}: {
  code: string;
  original?: string;
}) {
  const [copied, setCopied] = useState(false);
  const removed = original ? original.split("\n") : [];
  const added = code.split("\n");
  return (
    <div className="rw-suggestion">
      <div className="rw-suggestion-head">
        <span className="grow">Suggested change</span>
        <button
          type="button"
          title="复制建议代码"
          onClick={() => {
            void copyToClipboard(code).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            });
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <div className="rw-suggestion-lines">
        {removed.map((line, i) => (
          <div className="rw-suggestion-line del" key={"d" + i}>
            <span>−</span>
            <span>{line}</span>
          </div>
        ))}
        {added.map((line, i) => (
          <div className="rw-suggestion-line add" key={"a" + i}>
            <span>+</span>
            <span>{line}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function RichCommentBody({
  body,
  original,
  renderMarkdown,
}: {
  body: string;
  original?: string;
  renderMarkdown: (md: string) => ReactNode;
}) {
  const segments = parseSuggestions(body);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === "suggestion" ? (
          <SuggestionPreview
            key={idx}
            code={seg.code}
            original={idx === 0 || segments[idx - 1]?.kind === "markdown" ? original : undefined}
          />
        ) : (
          <div key={idx} className="prose">
            {renderMarkdown(seg.text)}
          </div>
        ),
      )}
    </>
  );
}

export function FindingCard({
  finding,
  originalCode,
  renderMarkdown,
  onFix,
  onConvertToNote,
  onDismiss,
}: {
  finding: ReviewFinding;
  originalCode?: string;
  renderMarkdown: (md: string) => ReactNode;
  onFix: (f: ReviewFinding) => void;
  onConvertToNote: (f: ReviewFinding) => void;
  onDismiss: (id: string) => void;
}) {
  const loc =
    (finding.side === "LEFT" ? "旧行 " : "新行 ") +
    (finding.startLine ? finding.startLine + "–" + finding.line : finding.line);
  return (
    <div
      className="rw-finding"
      id={"finding-" + finding.id}
      data-severity={finding.severity}
      tabIndex={-1}
    >
      <div className="row wrap">
        <span className={"rw-sev " + finding.severity}>{finding.severity}</span>
        <Sparkles size={14} aria-hidden="true" />
        <strong className="grow">{finding.title}</strong>
        <span className="caption">{loc}</span>
      </div>
      <div className="prose" style={{ marginTop: 6 }}>
        {renderMarkdown(finding.body)}
      </div>
      {finding.suggestion && (
        <SuggestionPreview code={finding.suggestion} original={originalCode} />
      )}
      <div className="rw-thread-actions">
        <button
          type="button"
          className="soft"
          onClick={() => onFix(finding)}
          title="将此问题与修复要求填入对话"
        >
          <Wrench size={13} />
          修复
        </button>
        <button
          type="button"
          onClick={() => onConvertToNote(finding)}
          title="保存为行内批注，可进一步提交到 GitHub Review"
        >
          <MessageSquarePlus size={13} />
          转为批注
        </button>
        <span className="grow" />
        <button
          type="button"
          title="忽略此发现"
          aria-label="忽略此发现"
          onClick={() => onDismiss(finding.id)}
        >
          <X size={13} />
          忽略
        </button>
      </div>
    </div>
  );
}
