import { randomUUID } from "node:crypto";
import { request } from "./github";
import { hash } from "./state";
import { parsePR } from "./source";
import { hasTarget, reviewThreads, threadLocation } from "./remote-review";
import type { Pull } from "./types";

const stale = "PR 或原讨论已变化，请刷新并重新核对。";
const uncertain = "未能确认回复是否已发布，请先在 GitHub 核对，不要重复提交。";

async function inspect(pr: Pull, root: string, api: typeof request) {
  if (!pr.auth || !pr.viewer || !/^[1-9]\d{0,15}$/.test(root))
    throw Error(stale);
  const { path, repo, num } = parsePR(pr.url);
  const [latest, original] = await Promise.all([
    api(path, true),
    api("repos/" + repo + "/pulls/comments/" + root, true),
  ]);
  // The single-comment REST route is repository-scoped, not PR-scoped.
  if (
    latest?.head?.sha !== pr.sha ||
    latest?.base?.sha !== pr.baseSha ||
    latest?.state !== "open" ||
    original?.id !== Number(root) ||
    original?.pull_request_url?.toLowerCase() !==
      ("https://api.github.com/" + path).toLowerCase() ||
    original.in_reply_to_id != null ||
    !original.node_id
  )
    throw Error(stale);
  const [c] = await reviewThreads([original], pr, repo, num, api);
  if (
    !c ||
    !hasTarget(c, pr.sha) ||
    !c.anchor?.threadId ||
    c.anchor.resolved !== false
  )
    throw Error(stale);
  return {
    digest: hash(
      pr.url,
      pr.sha,
      pr.baseSha,
      pr.viewer,
      c,
      original.body,
      original.updated_at,
    ),
    root,
    url: pr.url,
    sha: pr.sha,
    viewer: pr.viewer,
    location: threadLocation(c),
    author: c.author,
    original: c.body,
  };
}
export type ReplyPreview = Omit<
  Awaited<ReturnType<typeof inspect>>,
  "digest"
> & { body: string; ticket: string };

export class ReplyTickets {
  private jobs = new Map<
    string,
    {
      session: string;
      root: string;
      digest: string;
      body: string;
      expires: number;
    }
  >();
  clear() {
    this.jobs.clear();
  }
  async prepare(
    session: string,
    pr: Pull,
    root: string,
    body: string,
    api = request,
  ): Promise<ReplyPreview> {
    if (!body.trim() || body.length > 10000) throw Error("请检查回复内容");
    const { digest, ...preview } = await inspect(pr, root, api);
    for (const [key, job] of this.jobs)
      if (job.expires <= Date.now() || job.session === session)
        this.jobs.delete(key);
    const ticket = randomUUID();
    this.jobs.set(ticket, {
      session,
      root,
      digest,
      body,
      expires: Date.now() + 120000,
    });
    return { ...preview, ticket, body };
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
    const current = await inspect(pr, job.root, api);
    if (current.digest !== job.digest) throw Error(stale);
    await verify();
    if (job.expires <= Date.now()) throw Error("确认已失效，请重新预览");
    try {
      const reply = await api(
        parsePR(pr.url).path + "/comments/" + job.root + "/replies",
        true,
        "POST",
        { body: job.body },
      );
      if (
        !reply?.id ||
        String(reply.in_reply_to_id) !== job.root ||
        reply.user?.login?.toLowerCase() !== pr.viewer!.toLowerCase() ||
        reply.body !== job.body
      )
        throw Error(uncertain);
      return true;
    } catch {
      throw Error(uncertain);
    }
  }
}
