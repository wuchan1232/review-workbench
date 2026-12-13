import { useEffect, useState } from "react";
import { GitBranch } from "lucide-react";
import { call } from "./bridge";
import { Menu } from "./Menu";

export function CompareBranch({
  dir,
  current,
  onChange,
}: {
  dir: string;
  current: string;
  onChange: (ref: string) => void;
}) {
  return (
    <Menu
      label="选择基准分支"
      styleName="soft"
      trigger={
        <>
          <GitBranch />
          基准分支
        </>
      }
    >
      {(close) => (
        <BranchItems
          dir={dir}
          current={current}
          onChange={(ref) => {
            close();
            onChange(ref);
          }}
        />
      )}
    </Menu>
  );
}
function BranchItems({
  dir,
  current,
  onChange,
}: {
  dir: string;
  current: string;
  onChange: (ref: string) => void;
}) {
  const [refs, setRefs] = useState<string[]>();
  const [error, fail] = useState("");
  const [retry, bump] = useState(0);
  useEffect(() => {
    let live = true;
    fail("");
    call<string[]>("review_refs", { dir }, () => live)
      .then((r) => {
        if (live) setRefs(r);
      })
      .catch(() => {
        if (live) fail("无法读取分支列表");
      });
    return () => {
      live = false;
    };
  }, [dir, retry]);
  return (
    <>
      <button
        type="button"
        onClick={() => onChange("")}
        aria-pressed={!current}
      >
        默认基准
      </button>
      {!refs && !error && <small className="caption">正在读取分支…</small>}
      {error && (
        <button type="button" onClick={() => bump((n) => n + 1)}>
          {error} · 重试
        </button>
      )}
      {refs?.map((ref) => (
        <button
          type="button"
          key={ref}
          title={ref}
          aria-pressed={current === ref}
          onClick={() => onChange(ref)}
        >
          {ref.replace(/^refs\/(heads|remotes)\//, "")}
        </button>
      ))}
    </>
  );
}
