import type { Pull, Summary } from "./types";
import { parsePR } from "./source";

export type StackMember = Summary & { relation: "base" | "dependent" };
export type PullStack = { members: StackMember[]; partial: boolean };
type Read = (path: string, auth: boolean) => Promise<any>;
type Ref = { ref?: string; sha?: string; repo?: { full_name?: string } | null };

function matches(
  candidate: Ref | undefined,
  name: string,
  ref: string,
  sha: string,
) {
  return (
    candidate?.repo?.full_name?.toLowerCase() === name.toLowerCase() &&
    candidate?.ref === ref &&
    candidate?.sha === sha
  );
}

/** Only label directly verified open links as a stack; names alone are not evidence. */
export async function pullStack(pr: Pull, read: Read): Promise<PullStack> {
  const { repo, path, num } = parsePR(pr.url);
  const p = await read(path, pr.auth);
  if (
    !matches(p?.base, repo, pr.base, pr.baseSha) ||
    p.head?.ref !== pr.head ||
    p.head?.sha !== pr.sha ||
    p.state !== "open"
  )
    return { members: [], partial: p?.state === "open" };
  const endpoint = "repos/" + repo + "/pulls?";
  const queries: Array<["base" | "dependent", URLSearchParams]> = [];
  if (p.base?.repo?.default_branch && pr.base !== p.base.repo.default_branch)
    queries.push([
      "base",
      new URLSearchParams({
        state: "open",
        per_page: "100",
        head: repo.split("/")[0] + ":" + pr.base,
      }),
    ]);
  if (matches(p.head, repo, pr.head, pr.sha))
    queries.push([
      "dependent",
      new URLSearchParams({ state: "open", per_page: "100", base: pr.head }),
    ]);
  const result: PullStack = { members: [], partial: false };
  const found = new Set<string>();
  const pages = await Promise.all(
    queries.map(async ([relation, q]) => {
      try {
        const rows = await read(endpoint + q, pr.auth);
        return { relation, rows: Array.isArray(rows) ? rows : null };
      } catch {
        return { relation, rows: null };
      }
    }),
  );
  for (const { relation, rows } of pages) {
    if (!rows || rows.length >= 100) result.partial = true;
    for (const member of rows || []) {
      if (member?.state !== "open" || typeof member.title !== "string")
        continue;
      if (
        relation === "base"
          ? !matches(member.head, repo, pr.base, pr.baseSha)
          : !matches(member.base, repo, pr.head, pr.sha)
      )
        continue;
      try {
        const target = parsePR(member.html_url);
        if (
          target.repo.toLowerCase() !== repo.toLowerCase() ||
          target.num === num ||
          found.has(target.num)
        )
          continue;
        found.add(target.num);
        result.members.push({
          url: target.url,
          title: member.title,
          author: member.user?.login || "GitHub",
          time: member.updated_at || "",
          relation,
        });
      } catch {
        /* malformed provider row cannot become a link */
      }
    }
  }
  return result;
}
