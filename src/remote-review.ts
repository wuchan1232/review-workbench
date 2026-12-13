import type { Extra, Pull, Line, Note } from "./types";

export type RemoteComment = Extra["comments"][number];
type ThreadInfo = { id: string; isResolved: boolean; isOutdated: boolean };
type Api = (
  path: string,
  auth: boolean,
  method: "POST",
  data: unknown,
) => Promise<any>;

const REACTION_KEYS = [
  "+1",
  "-1",
  "laugh",
  "confused",
  "heart",
  "hooray",
  "rocket",
  "eyes",
] as const;

export function extractReactions(
  raw: any,
): { content: string; count: number }[] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: { content: string; count: number }[] = [];
  for (const key of REACTION_KEYS) {
    const count = Number(raw[key]);
    if (Number.isSafeInteger(count) && count > 0) out.push({ content: key, count });
  }
  return out.length ? out : undefined;
}

// REST has current/original anchors and reply IDs, but not thread resolution.
// Missing GraphQL data never implies that a thread is unresolved.
export async function reviewThreads(
  inline: any[],
  pr: Pull,
  repo: string,
  num: string | number,
  api: Api,
): Promise<RemoteComment[]> {
  const graph = new Map<string, ThreadInfo>();
  let changed = false;
  if (pr.auth && inline.some((c) => c.node_id && !c.in_reply_to_id)) {
    const [owner, name] = repo.split("/");
    try {
      const result = await api("graphql", true, "POST", {
        query: `query ReviewThreads($owner:String!,$name:String!,$number:Int!) {
          repository(owner:$owner,name:$name) { pullRequest(number:$number) {
            headRefOid baseRefOid reviewThreads(first:100) { nodes {
              id isResolved isOutdated comments(first:1) { nodes { id } }
            } }
          } }
        }`,
        variables: { owner, name, number: Number(num) },
      });
      const current = result?.data?.repository?.pullRequest;
      if (current) {
        changed =
          current.headRefOid !== pr.sha || current.baseRefOid !== pr.baseSha;
        if (!changed)
          for (const thread of current.reviewThreads?.nodes || []) {
            const key = thread?.comments?.nodes?.[0]?.id;
            if (key) graph.set(key, thread);
          }
      }
    } catch {
      /* REST-only accounts still show anchors and replies. */
    }
  }
  const text = (c: any) => ({
    author: c.user?.login || "GitHub",
    body: (c.body || "").slice(0, 6000),
    time: c.created_at || "",
  });
  const positive = (n: any): number | undefined =>
    Number.isSafeInteger(n) && n > 0 ? n : undefined;
  const side = (s: any): Note["side"] | undefined =>
    s === "LEFT" || s === "RIGHT" ? s : undefined;
  const roots = new Map<string, RemoteComment>();
  const result: RemoteComment[] = [];
  function add(c: any, orphan = false) {
    const thread = graph.get(c.node_id);
    const id = positive(c.id)?.toString();
    const line = positive(c.line);
    const valid =
      id &&
      line &&
      side(c.side) &&
      c.path &&
      c.commit_id &&
      c.commit_id === pr.sha;
    const status =
      c.subject_type === "file"
        ? "file"
        : thread?.isOutdated || c.line === null || c.position === null
          ? "outdated"
          : changed || orphan || !valid
            ? "unverified"
            : "current";
    const reactions = extractReactions(c.reactions);
    const entry: RemoteComment = {
      ...text(c),
      path: c.path,
      line,
      ...(c.node_id ? { nodeId: String(c.node_id) } : {}),
      ...(typeof c.diff_hunk === "string" && c.diff_hunk
        ? { diffHunk: c.diff_hunk.slice(0, 2000) }
        : {}),
      ...(reactions ? { reactions } : {}),
      anchor: {
        id: id || "unknown-" + result.length,
        threadId: thread?.id,
        sha: c.commit_id,
        originalSha: c.original_commit_id,
        originalLine: positive(c.original_line),
        side: side(c.side),
        startLine: positive(c.start_line),
        startSide: side(c.start_side),
        resolved: thread?.isResolved,
        status,
      },
    };
    if (id && !orphan) roots.set(id, entry);
    result.push(entry);
  }
  for (const c of inline) if (!c.in_reply_to_id) add(c);
  for (const c of inline)
    if (c.in_reply_to_id) {
      const root = roots.get(String(c.in_reply_to_id));
      if (root) (root.replies ??= []).push(text(c));
      else add(c, true);
    }
  return result;
}

export function hasTarget(c: RemoteComment, sha: string) {
  return !!(
    sha &&
    c.anchor?.status === "current" &&
    c.anchor.sha === sha &&
    c.anchor.side &&
    c.line &&
    c.path
  );
}
export function threadLocation(c: RemoteComment) {
  const a = c.anchor;
  const side =
    a?.side === "LEFT" ? "旧行 " : a?.side === "RIGHT" ? "新行 " : "行 ";
  const line = a?.status === "outdated" ? (a.originalLine ?? c.line) : c.line;
  const start =
    a?.startLine && a.startSide === a.side && a.status === "current"
      ? a.startLine + "–"
      : "";
  return c.path + (line ? " · " + side + start + line : "");
}
export function remoteRows(
  comments: RemoteComment[],
  path: string,
  sha: string,
  lines: Line[],
) {
  const byLine = new Map<string, RemoteComment[]>();
  for (const c of comments) {
    if (!hasTarget(c, sha) || c.path !== path) continue;
    const k = c.anchor!.side! + c.line;
    const entries = byLine.get(k) ?? [];
    entries.push(c);
    byLine.set(k, entries);
  }
  // Split displays the same context row twice. A thread still renders once.
  const seen = new Set<string>();
  const rows = new Map<Line, RemoteComment[]>();
  if (byLine.size)
    for (const line of lines) {
      const list: RemoteComment[] = [];
      for (const k of ["LEFT" + line.left, "RIGHT" + line.right]) {
        if (seen.has(k) || !byLine.has(k)) continue;
        list.push(...byLine.get(k)!);
        seen.add(k);
      }
      if (list.length) rows.set(line, list);
    }
  return rows;
}
