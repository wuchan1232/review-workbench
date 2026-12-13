import { useEffect, useState } from "react";
import { Check, ChevronRight, ChevronLeft } from "lucide-react";
import { call } from "./bridge";
import type { MergeMethod, MergeOptions } from "./types";

const methods = { merge: "合并", squash: "压缩并合并", rebase: "变基并合并" };
export const methodNames = {
  merge: "Merge",
  squash: "Squash",
  rebase: "Rebase",
};

export function MergeMenu({
  session,
  method,
  change,
  prepare,
}: {
  session: string;
  method: MergeMethod;
  change: (method: MergeMethod) => void;
  prepare: (op: MergeMethod | `auto_${MergeMethod}`) => void;
}) {
  const [choosing, choose] = useState(false);
  const [settings, set] = useState<MergeOptions>();
  const [error, fail] = useState("");
  useEffect(() => {
    let alive = true;
    set(undefined);
    fail("");
    call<MergeOptions>("merge_options", { session })
      .then((v) => {
        if (alive) set(v);
      })
      .catch((e) => {
        if (alive) fail(e.message);
      });
    return () => {
      alive = false;
    };
  }, [session]);
  const blocked = settings && !settings.methods.includes(method);
  const immediate =
    error ||
    (!settings
      ? "正在核对合并条件"
      : blocked
        ? "仓库不支持此方式，请重新选择"
        : settings.blocking?.join(" · ") || "");
  const reason =
    error ||
    settings?.reason ||
    (!settings ? "正在检查自动合并权限" : blocked ? "请更换合并方式" : "");
  if (choosing)
    return (
      <>
        <button onClick={() => choose(false)}>
          <span className="row">
            <ChevronLeft />
            合并方式
          </span>
        </button>
        <hr />
        {(Object.keys(methods) as MergeMethod[]).map((k) => (
          <button
            key={k}
            disabled={settings && !settings.methods.includes(k)}
            aria-pressed={method === k}
            onClick={() => {
              change(k);
              choose(false);
            }}
          >
            <span>
              {methods[k]} <small>{methodNames[k]}</small>
            </span>
            {k === method && <Check />}
          </button>
        ))}
      </>
    );
  return (
    <>
      {immediate && (
        <small className="merge-evidence" role="status">
          {immediate}
        </small>
      )}
      {!!settings?.notices?.length && (
        <small className="merge-evidence">{settings.notices.join(" · ")}</small>
      )}
      <button
        disabled={!!immediate}
        title={immediate || undefined}
        onClick={() => prepare(method)}
      >
        合并
      </button>
      <button
        disabled={!!reason}
        title={reason}
        onClick={() => prepare(`auto_${method}`)}
      >
        {reason.startsWith("已启用") ? "已启用自动合并" : "启用自动合并"}
      </button>
      <hr />
      <button onClick={() => choose(true)}>
        合并方式{" "}
        <small className="row">
          {methodNames[method]}
          <ChevronRight />
        </small>
      </button>
    </>
  );
}
