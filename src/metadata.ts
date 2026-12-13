import { z } from "zod";
import { randomUUID } from "node:crypto";
import { request } from "./github";
import { parsePR } from "./source";
import { hash } from "./state";
import type { Pull } from "./types";

export const metadataChange = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("title"),
      value: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .regex(/^[^\r\n]+$/),
    })
    .strict(),
  z.object({ kind: z.literal("body"), value: z.string().max(65536) }).strict(),
  z
    .object({
      kind: z.literal("reviewer"),
      value: z.string().regex(/^[a-z\d][a-z\d-]{0,38}(?:_[a-z\d-]+)?$/i),
    })
    .strict(),
  z
    .object({
      kind: z.enum(["labelAdd", "labelRemove"]),
      value: z.string().min(1).max(100),
    })
    .strict(),
  z.object({ kind: z.enum(["close", "reopen", "draft", "ready"]) }).strict(),
]);
export type MetadataChange = z.infer<typeof metadataChange>;
export type MetadataPreview = {
  summary: string;
  before: string;
  after: string;
  ticket: string;
};
export type LabelCatalog = { labels: string[]; partial: boolean };

function authenticated(pr: Pull) {
  if (!pr.auth || !pr.viewer) throw Error("请先连接 GitHub 账号");
  return parsePR(pr.url);
}
export async function labelCatalog(
  pr: Pull,
  api = request,
): Promise<LabelCatalog> {
  const { repo } = authenticated(pr);
  const rows = await api("repos/" + repo + "/labels?per_page=100", true);
  if (!Array.isArray(rows)) throw Error("无法读取标签");
  return {
    labels: rows.map((r) => r.name).filter((x) => typeof x === "string"),
    partial: rows.length >= 100,
  };
}
function state(p: any) {
  return p.merged
    ? "已合并"
    : p.state === "closed"
      ? "已关闭"
      : p.state === "open"
        ? p.draft
          ? "草稿"
          : "已打开"
        : "";
}
function labels(p: any) {
  return p.labels.map((l: any) => l.name as string) as string[];
}
const stale = "PR 已变化，请刷新后重新确认";
const uncertain = "无法确认 GitHub 是否已保存。请先刷新核对，不要重复提交。";

// Construct the complete mutation server-side. The UI never supplies a query,
// repository ID, label node ID, reviewer node ID, or arbitrary endpoint.
export async function planMetadata(
  pr: Pull,
  change: MetadataChange,
  api = request,
) {
  const { path, repo } = authenticated(pr);
  const p = await api(path, true);
  if (
    !p.node_id ||
    p.head?.sha !== pr.sha ||
    p.base?.sha !== pr.baseSha ||
    p.base?.ref !== pr.base ||
    state(p) !== pr.state ||
    p.merged ||
    (change.kind === "reopen" ? p.state !== "closed" : p.state !== "open")
  )
    throw Error(stale);
  const id = p.node_id;
  let operation = "updatePullRequest",
    field = "pullRequest",
    input: Record<string, unknown> = { pullRequestId: id };
  let summary = "",
    before = "",
    after = "";
  switch (change.kind) {
    case "title":
    case "body": {
      const k = change.kind;
      if ((p[k] || "") !== pr[k]) throw Error(stale);
      summary = k === "title" ? "修改 PR 标题" : "修改 PR 说明";
      before = pr[k];
      after = change.value;
      if (before === after) throw Error("内容没有变化");
      input[k] = after;
      break;
    }
    case "labelAdd":
    case "labelRemove": {
      const add = change.kind === "labelAdd";
      if (
        labels(p).includes(change.value) === add ||
        pr.labels.includes(change.value) === add
      )
        throw Error(stale);
      const label = add
        ? (await api("repos/" + repo + "/labels?per_page=100", true)).find(
            (l: any) => l.name === change.value,
          )
        : p.labels.find((l: any) => l.name === change.value);
      if (!label?.node_id) throw Error("标签已失效或不在当前目录中，请刷新");
      operation = add ? "addLabelsToLabelable" : "removeLabelsFromLabelable";
      field = "labelable";
      input = { labelableId: id, labelIds: [label.node_id] };
      summary = add ? "添加标签" : "移除标签";
      before = add ? "未添加" : label.name;
      after = add ? label.name : "已移除";
      break;
    }
    case "reviewer": {
      const user = await api("users/" + change.value, true);
      if (
        !user?.node_id ||
        user.type !== "User" ||
        user.login?.toLowerCase() !== change.value.toLowerCase()
      )
        throw Error("未找到该 GitHub 用户");
      if (user.login.toLowerCase() === pr.author.toLowerCase())
        throw Error("不能请求 PR 作者审查自己的更改");
      if (!Array.isArray(p.requested_reviewers))
        throw Error("无法核对当前审查人");
      if (p.requested_reviewers.some((u: any) => u.node_id === user.node_id))
        throw Error("已请求此用户审查");
      operation = "requestReviews";
      input.userIds = [user.node_id];
      input.union = true;
      summary = "请求审查";
      before = "保留现有审查人";
      after = "@" + user.login + " · GitHub 可能会通知对方";
      break;
    }
    case "close":
    case "reopen":
      summary = change.kind === "close" ? "关闭 PR" : "重新打开 PR";
      input.state = change.kind === "close" ? "CLOSED" : "OPEN";
      before = pr.state;
      after = change.kind === "close" ? "已关闭" : p.draft ? "草稿" : "已打开";
      break;
    case "ready":
    case "draft":
      if (p.draft !== (change.kind === "ready")) throw Error(stale);
      operation =
        change.kind === "ready"
          ? "markPullRequestReadyForReview"
          : "convertPullRequestToDraft";
      summary = change.kind === "ready" ? "标记为可审查" : "转为草稿";
      before = pr.state;
      after = change.kind === "ready" ? "已打开" : "草稿";
      break;
  }
  const type = operation[0].toUpperCase() + operation.slice(1) + "Input";
  const query =
    "mutation($input:" +
    type +
    "!){" +
    operation +
    "(input:$input){" +
    field +
    "{id}}}";
  return { summary, before, after, query, input, id, operation, field };
}

export class MetadataTickets {
  private jobs = new Map<
    string,
    { session: string; change: MetadataChange; digest: string; expires: number }
  >();
  clear() {
    this.jobs.clear();
  }
  async prepare(
    session: string,
    pr: Pull,
    change: MetadataChange,
    api = request,
  ): Promise<MetadataPreview> {
    const plan = await planMetadata(pr, change, api);
    const ticket = randomUUID();
    for (const [k, job] of this.jobs)
      if (job.session === session || job.expires < Date.now())
        this.jobs.delete(k);
    this.jobs.set(ticket, {
      session,
      change,
      digest: hash(pr.url, pr.viewer, pr.sha, pr.baseSha, plan),
      expires: Date.now() + 120000,
    });
    const { summary, before, after } = plan;
    return { ticket, summary, before, after };
  }
  async confirm(
    session: string,
    pr: Pull,
    ticket: string,
    verify: () => Promise<void>,
    api = request,
  ) {
    const job = this.jobs.get(ticket);
    this.jobs.delete(ticket);
    if (!job || job.session !== session || job.expires <= Date.now())
      throw Error("确认已失效，请重新预览");
    const plan = await planMetadata(pr, job.change, api);
    if (job.digest !== hash(pr.url, pr.viewer, pr.sha, pr.baseSha, plan))
      throw Error(stale);
    await verify();
    if (job.expires <= Date.now()) throw Error("确认已失效，请重新预览");
    try {
      const response = await api("graphql", true, "POST", {
        query: plan.query,
        variables: { input: plan.input },
      });
      if (
        response?.errors?.length ||
        response?.data?.[plan.operation]?.[plan.field]?.id !== plan.id
      )
        throw Error(uncertain);
      const latest = await api(parsePR(pr.url).path, true);
      if (latest.node_id !== plan.id) throw Error(uncertain);
      const c = job.change;
      let ok = false;
      if (c.kind === "title" || c.kind === "body")
        ok = (latest[c.kind] || "") === c.value;
      else if (c.kind === "reviewer")
        ok = latest.requested_reviewers?.some(
          (r: any) => r.node_id === (plan.input.userIds as string[])[0],
        );
      else if (c.kind === "labelAdd" || c.kind === "labelRemove")
        ok =
          latest.labels.some(
            (l: any) => l.node_id === (plan.input.labelIds as string[])[0],
          ) ===
          (c.kind === "labelAdd");
      else ok = state(latest) === plan.after;
      if (!ok) throw Error(uncertain);
      await verify();
      return true;
    } catch {
      throw Error(uncertain);
    }
  }
}
