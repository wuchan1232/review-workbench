import { useEffect, useState } from "react";
import { GitPullRequest, Layers } from "lucide-react";
import { call } from "./bridge";
import { parsePR } from "./source";
import type { PullStack, StackMember } from "./stack";
import "./stack.css";

export function Stack({
  session,
  onOpen,
}: {
  session: string;
  onOpen: (member: StackMember) => void;
}) {
  const [data, setData] = useState<PullStack>();
  useEffect(() => {
    let active = true;
    call<PullStack>("pull_stack", { session }, () => active)
      .then((value) => {
        if (active) setData(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session]);
  if (!data?.members.length) return null;
  return (
    <section className="pull-stack" aria-label="关联 Pull Requests">
      <h2>
        <Layers aria-hidden="true" /> Stack · 关联 Pull Requests
      </h2>
      <ul>
        {data.members.map((member) => (
          <li key={member.url}>
            <button type="button" onClick={() => onOpen(member)}>
              <GitPullRequest aria-hidden="true" />
              <span className="cut">{member.title}</span>
              <small>
                #{parsePR(member.url).num} ·{" "}
                {member.relation === "base" ? "上游" : "下游"}
              </small>
            </button>
          </li>
        ))}
      </ul>
      {data.partial && <small className="caption">仅显示已核对的关联项</small>}
    </section>
  );
}
