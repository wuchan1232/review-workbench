import { gh, identity, checkViewer } from "./auth";
import {
  defaults,
  type Section,
  type Dashboard,
  type MergeMethod,
  type ReviewerState,
} from "./types";
import { extractHunks, parseDiff } from "./diff";
import { extractReactions, reviewThreads } from "./remote-review";
import { hash } from "./state";
import { safePath, validSha } from "./git";
import type { Pull, Summary, FileChange, Note, Extra } from "./types";

import { checkRepo, parsePR } from "./source";
import { collectChecks, mergeSignals } from "./checks";

const MAX_REMOTE_FILE_BYTES = 512 * 1024;
const fileCache = new Map<string, string[]>();

// A quick series of selections must not start an unbounded number of gh processes.
let running = 0;
const readers: Array<() => void> = [];
export async function request(
  path: string,
  auth: boolean,
  method: "GET" | "POST" | "PUT" = "GET",
  data?: unknown,
): Promise<any> {
  if (method !== "GET") return fetchGitHub(path, auth, method, data);
  if (running >= 10)
    await new Promise<void>((resolve) => readers.push(resolve));
  else running++;
  try {
    return await fetchGitHub(path, auth, method, data);
  } finally {
    const next = readers.shift();
    if (next) next();
    else running--;
  }
}
async function fetchGitHub(
  path: string,
  auth: boolean,
  method: "GET" | "POST" | "PUT" = "GET",
  data?: unknown,
): Promise<any> {
  if (auth)
    return JSON.parse(
      await gh(
        [
          "api",
          "--hostname",
          "github.com",
          "--method",
          method,
          path,
          ...(data ? ["--input", "-"] : []),
        ],
        data,
      ),
    );
  if (method !== "GET") throw Error("未登录，只支持读取公开 PR");
  const r = await fetch("https://api.github.com/" + path, {
    headers: {
      "User-Agent": "review-workbench",
      Accept: "application/vnd.github+json",
    },
    signal: AbortSignal.timeout(22000),
    redirect: "error",
  }).catch(() => {
    throw Error("GitHub 连接失败，请检查网络");
  });
  if (!r.ok)
    throw Error(
      "GitHub " +
        r.status +
        ([403, 429].includes(r.status)
          ? " · 权限不足或请求次数达到上限，稍后重试或使用 gh auth login"
          : " · 请检查链接，私有仓库需要 gh auth login"),
    );
  return r.json();
}
export function summary(p: any, preview = false): Summary {
  return {
    url: parsePR(p.html_url).url,
    title: p.title,
    author: p.user?.login || "GitHub",
    time: p.updated_at,
    ...(preview
      ? {
          preview: {
            state:
              p.merged_at || p.pull_request?.merged_at
                ? "已合并"
                : p.state === "open"
                  ? p.draft
                    ? "草稿"
                    : "已打开"
                  : undefined,
            head: p.head?.ref,
            base: p.base?.ref,
            created: p.created_at,
            labels: p.labels?.slice(0, 6).map((l: any) => l.name),
            body: p.body?.length <= 4096 ? p.body : undefined,
          },
        }
      : {}),
  };
}
// Use what GitHub already returned for the initial paint, with a bounded MCP payload.
function summaries(rows: any[]): Summary[] {
  let budget = 64 * 1024;
  return rows.map((row) => {
    const result = summary(row, true);
    if ((budget -= Buffer.byteLength(JSON.stringify(result.preview))) < 0)
      delete result.preview;
    return result;
  });
}
export async function list(
  group: Exclude<Section, "saved">,
  repo: string,
  auth: boolean,
  user = "@me",
) {
  if (group === "current")
    return summaries(
      await request(
        "repos/" +
          checkRepo(repo) +
          "/pulls?state=open&sort=updated&per_page=100",
        auth,
      ),
    );
  if (!auth) throw Error("请先在终端运行 gh auth login，再刷新");
  const queries = {
    mine: "is:open author:" + user,
    requested: "is:open user-review-requested:@me",
    team: "is:open team-review-requested-user:" + user,
    merged: "is:merged author:" + user,
    recent: "involves:" + user,
  };
  const q = "is:pr " + queries[group];
  const res = await request(
    "search/issues?sort=updated&per_page=100&q=" + encodeURIComponent(q),
    true,
  );
  return summaries(res.items);
}
const photos = new Map<string, string>();
async function photo(login: string) {
  if (photos.has(login)) return photos.get(login);
  try {
    const r = await fetch(
      "https://avatars.githubusercontent.com/" +
        encodeURIComponent(login) +
        "?s=80",
      { signal: AbortSignal.timeout(5000), redirect: "error" },
    );
    const type = r.headers.get("content-type") || "";
    if (
      !r.ok ||
      !/^image\/(png|jpeg|gif|webp)$/.test(type) ||
      Number(r.headers.get("content-length")) > 90000
    )
      return;
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 90000) return;
    const image = "data:" + type + ";base64," + data.toString("base64");
    photos.set(login, image);
    return image;
  } catch {
    return;
  }
}
export async function dashboard(
  login: string,
  repo: string,
  visible: Section[] = defaults.visible,
  verified?: string,
): Promise<Dashboard> {
  checkViewer(login, verified ?? (await identity()).login);
  const warnings: string[] = [];
  async function section<T>(label: string, task: Promise<T>) {
    try {
      return await task;
    } catch {
      warnings.push(label + "同步失败");
      return undefined;
    }
  }
  const load = (key: Exclude<Section, "current" | "saved">, label: string) =>
    visible.includes(key)
      ? section(label, list(key, "", true, login))
      : undefined;
  const [repos, mine, requested, team, recent, merged, current, avatar] =
    await Promise.all([
      visible.includes("current")
        ? section(
            "仓库",
            request("user/repos?sort=pushed&per_page=100", true).then(
              (rows) =>
                rows.flatMap((r: any) => {
                  try {
                    return [checkRepo(r.full_name)];
                  } catch {
                    return [];
                  }
                }) as string[],
            ),
          )
        : [],
      load("mine", "我创建的 PR"),
      load("requested", "待审查 PR"),
      load("team", "团队审查"),
      load("recent", "最近活动"),
      load("merged", "最近合并"),
      repo && visible.includes("current")
        ? section("当前仓库", list("current", repo, true))
        : undefined,
      photo(login),
    ]);
  checkViewer(login, (await identity()).login);
  return {
    login,
    repo,
    avatar,
    repos: repos || [],
    mine,
    requested,
    team,
    recent,
    merged,
    current,
    warnings,
  };
}
export async function metadata(url: string, auth: boolean, api = request) {
  const ref = parsePR(url);
  const p = await api(ref.path, auth);
  const labelDetails = Array.isArray(p.labels)
    ? p.labels.map((l: any) => ({
        name: String(l.name || ""),
        ...(typeof l.color === "string" && /^[0-9a-f]{6}$/i.test(l.color)
          ? { color: l.color }
          : {}),
        ...(typeof l.description === "string" && l.description
          ? { description: l.description.slice(0, 200) }
          : {}),
      }))
    : [];
  const pr: Pull = {
    ...summary(p),
    auth,
    base: p.base.ref,
    head: p.head.ref,
    sha: validSha(p.head.sha),
    baseSha: validSha(p.base.sha),
    hasConflicts: p.state === "open" && !p.merged && p.mergeable === false,
    created: p.created_at,
    reviewers: [
      ...(p.requested_reviewers || []).map((x: any) => x.login),
      ...(p.requested_teams || []).map((x: any) => x.name),
    ],
    labels: labelDetails.map((l: { name: string }) => l.name),
    ...(labelDetails.length ? { labelDetails } : {}),
    state: p.merged
      ? "已合并"
      : p.state === "closed"
        ? "已关闭"
        : p.draft
          ? "草稿"
          : "已打开",
    body: p.body || "",
    total: p.changed_files,
    plus: p.additions,
    minus: p.deletions,
  };
  return pr;
}
export async function pull(url: string, auth: boolean, api = request) {
  return pullFiles(await metadata(url, auth, api), api);
}
function fileDiffResult(f: FileChange, patch?: string) {
  const lines = parseDiff(patch || "");
  return {
    lines,
    hunks: extractHunks(lines),
    notice: f.binary
      ? "GitHub 未提供文本差异，可能是二进制、大文件或纯重命名"
      : undefined,
  };
}
export async function pullFiles(
  pr: Pull,
  api = request,
  verify?: () => Promise<void>,
) {
  const ref = parsePR(pr.url),
    auth = pr.auth;
  const files: FileChange[] = [],
    patches = new Map<string, string>();
  const pages = Math.min(30, Math.ceil(pr.total / 100));
  for (let start = 1; start <= pages; start += 3) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(3, pages - start + 1) }, (_, i) =>
        api(ref.path + "/files?per_page=100&page=" + (start + i), auth),
      ),
    );
    for (const r of batch.flat()) {
      const path = safePath(r.filename),
        id = hash(path);
      files.push({
        path,
        id,
        stage: "PR",
        status: r.status[0].toUpperCase(),
        old: r.previous_filename,
        plus: r.additions,
        minus: r.deletions,
        binary: !r.patch,
        stamp: hash(r.sha, r.patch),
      });
      if (r.patch) patches.set(id, r.patch);
    }
    if (batch.some((rows) => rows.length < 100)) break;
  }
  const [latest] = await Promise.all([api(ref.path, auth), verify?.()]);
  if (latest.head.sha !== pr.sha || latest.base.sha !== pr.baseSha)
    throw Error("加载时 PR 已更新，请刷新");
  return {
    pr,
    scope: hash(ref.url.toLowerCase()),
    branch: pr.head,
    base: pr.base,
    files,
    diff: async (f: FileChange) => fileDiffResult(f, patches.get(f.id)),
  };
}
export async function fetchCommitFiles(
  pr: Pull,
  commitSha: string,
  api = request,
) {
  const ref = parsePR(pr.url);
  const sha = validSha(commitSha);
  const data = await api("repos/" + ref.repo + "/commits/" + sha, pr.auth);
  const files: FileChange[] = [];
  const patches = new Map<string, string>();
  for (const r of data?.files || []) {
    const path = safePath(r.filename);
    const id = hash(path);
    files.push({
      path,
      id,
      stage: "提交",
      status: String(r.status || "M")[0].toUpperCase(),
      old: r.previous_filename,
      plus: Number(r.additions) || 0,
      minus: Number(r.deletions) || 0,
      binary: !r.patch,
      stamp: hash(sha, r.sha, r.patch),
    });
    if (r.patch) patches.set(id, r.patch);
  }
  return {
    files,
    diff: async (f: FileChange) => fileDiffResult(f, patches.get(f.id)),
  };
}
export async function fetchFileLines(
  pr: Pull,
  filePath: string,
  startLine: number,
  endLine: number,
  api = request,
): Promise<{ lines: { line: number; text: string }[]; totalLines: number }> {
  const path = safePath(filePath);
  const { repo } = parsePR(pr.url);
  const key = repo + "\0" + pr.sha + "\0" + path;
  let all = fileCache.get(key);
  if (!all) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const data = await api(
      "repos/" + repo + "/contents/" + encoded + "?ref=" + pr.sha,
      pr.auth,
    );
    if (!data || Array.isArray(data) || data.encoding !== "base64" || typeof data.content !== "string")
      throw Error("GitHub 未提供该文件完整源码");
    const buf = Buffer.from(data.content, "base64");
    if (buf.byteLength > MAX_REMOTE_FILE_BYTES)
      throw Error("文件过大，无法展开上下文");
    if (buf.includes(0)) throw Error("二进制文件无法展开上下文");
    all = buf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
    if (all.length > 1 && all[all.length - 1] === "") all.pop();
    if (fileCache.size >= 24) fileCache.delete(fileCache.keys().next().value!);
    fileCache.set(key, all);
  }
  const s = Math.max(1, startLine);
  const e = Math.min(all.length, Math.max(s, endLine));
  const lines: { line: number; text: string }[] = [];
  for (let n = s; n <= e; n++) lines.push({ line: n, text: all[n - 1] ?? "" });
  return { lines, totalLines: all.length };
}
function computeReviewerStates(pr: Pull, reviews: any[]): ReviewerState[] {
  const byLogin = new Map<string, ReviewerState>();
  for (const r of reviews || []) {
    const login = r.user?.login;
    const state = r.state as ReviewerState["state"] | undefined;
    if (!login || !state || state === "DISMISSED") continue;
    if (login.toLowerCase() === pr.author.toLowerCase() && state === "COMMENTED")
      continue;
    const prev = byLogin.get(login);
    if (
      prev &&
      (prev.state === "APPROVED" || prev.state === "CHANGES_REQUESTED") &&
      state === "COMMENTED"
    )
      continue;
    byLogin.set(login, {
      login,
      state,
      outdated: !!(r.commit_id && r.commit_id !== pr.sha),
    });
  }
  for (const login of pr.reviewers || []) {
    byLogin.set(login, { login, state: "PENDING" });
  }
  return [...byLogin.values()];
}
export async function activity(pr: Pull, api = request): Promise<Extra> {
  const { path, repo, num } = parsePR(pr.url),
    root = "repos/" + repo;
  const warnings: string[] = [],
    comments: Extra["comments"] = [];
  async function get(endpoint: string, key: string) {
    try {
      return await api(endpoint + "?per_page=100", pr.auth);
    } catch {
      warnings.push(key + "不可用");
      return null;
    }
  }
  const [runs, states, discussion, review, inline, history] = await Promise.all(
    [
      get(root + "/commits/" + pr.sha + "/check-runs", "检查"),
      get(root + "/commits/" + pr.sha + "/status", "提交状态"),
      get(root + "/issues/" + num + "/comments", "讨论"),
      get(path + "/reviews", "审查"),
      get(path + "/comments", "行内评论"),
      get(path + "/commits", "提交记录"),
    ],
  );
  const commits = (history || []).map((r: any) => ({
    sha: r.sha,
    author: r.author?.login || r.commit?.author?.name || "GitHub",
    time: r.commit?.committer?.date || r.commit?.author?.date,
    title: (r.commit?.message || "").split("\n")[0].slice(0, 300),
  }));
  const reviewerStates = computeReviewerStates(pr, review || []);
  const { checks, checksPartial } = collectChecks(pr, runs, states);
  if (checksPartial) warnings.push("检查信息不全，请在 GitHub 核对");
  comments.push(...(await reviewThreads(inline || [], pr, repo, num, api)));
  for (const r of [...(discussion || []), ...(review || [])]) {
    const reactions = extractReactions(r.reactions);
    comments.push({
      author: r.user?.login || "GitHub",
      body: (r.body || "").slice(0, 6000),
      time: r.created_at || r.submitted_at,
      state: r.state,
      ...(reactions ? { reactions } : {}),
    });
  }
  comments.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  if (
    [discussion, review, inline, history].some((v) => v?.length === 100) ||
    comments.length > 80
  )
    warnings.push("仅展示部分记录，完整内容见 GitHub");
  return {
    checks,
    checksPartial,
    commits,
    ...(reviewerStates.length ? { reviewerStates } : {}),
    comments: comments.slice(-80),
    warnings,
  };
}
export async function resolveThread(
  pr: Pull,
  threadId: string,
  resolve: boolean,
  api = request,
) {
  if (!pr.auth || !pr.viewer) throw Error("请先登录 GitHub CLI");
  if (!threadId || threadId.length > 128 || /\s/.test(threadId))
    throw Error("无效讨论线程标识");
  const { path } = parsePR(pr.url);
  const latest = await api(path, true);
  if (
    latest.head?.sha !== pr.sha ||
    latest.base?.sha !== pr.baseSha ||
    latest.state !== "open"
  )
    throw Error("PR 已更新或关闭，请刷新后再试");
  const field = resolve ? "resolveReviewThread" : "unresolveReviewThread";
  const inputType = resolve
    ? "ResolveReviewThreadInput"
    : "UnresolveReviewThreadInput";
  const res = await api("graphql", true, "POST", {
    query: `mutation($input:${inputType}!){${field}(input:$input){thread{id isResolved}}}`,
    variables: { input: { threadId } },
  });
  const thread = res?.data?.[field]?.thread;
  if (res?.errors?.length || thread?.id !== threadId || thread?.isResolved !== resolve)
    throw Error("无法更新讨论解决状态，请刷新后核对");
  return { threadId, resolved: resolve };
}
export async function mergeOptions(pr: Pull, api = request) {
  if (!pr.auth) throw Error("请先登录 GitHub CLI");
  const { repo, num } = parsePR(pr.url);
  const [owner, name] = repo.split("/");
  const result = await api("graphql", true, "POST", {
    query: `query($owner:String!,$name:String!,$number:Int!) {
      repository(owner:$owner,name:$name) {
        autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerPermission
        pullRequest(number:$number) {
          id headRefOid baseRefOid viewerCanEnableAutoMerge autoMergeRequest {mergeMethod}
          state isDraft mergeable mergeStateStatus reviewDecision
          statusCheckRollup {
            state
            contexts(first:100) {
              pageInfo {hasNextPage}
              nodes {
                ... on CheckRun {isRequired(pullRequestNumber:$number) status conclusion}
                ... on StatusContext {isRequired(pullRequestNumber:$number) state}
              }
            }
          }
        }
      }
    }`,
    variables: { owner, name, number: Number(num) },
  });
  const r = result.data?.repository,
    p = r?.pullRequest;
  if (result.errors?.length || !p?.id) throw Error("无法读取合并设置");
  if (p.headRefOid !== pr.sha || p.baseRefOid !== pr.baseSha)
    throw Error("PR 已更新，请刷新");
  const methods: MergeMethod[] = [];
  if (r.mergeCommitAllowed) methods.push("merge");
  if (r.squashMergeAllowed) methods.push("squash");
  if (r.rebaseMergeAllowed) methods.push("rebase");
  const reason = p.autoMergeRequest
    ? "已启用自动合并 · " + p.autoMergeRequest.mergeMethod
    : !r.autoMergeAllowed
      ? "仓库未开启自动合并"
      : !p.viewerCanEnableAutoMerge
        ? "当前账号或 PR 状态不支持自动合并"
        : "";
  return { id: p.id as string, methods, reason, ...mergeSignals(r) };
}
export type Operation =
  | "inline"
  | `auto_${MergeMethod}`
  | "COMMENT"
  | "APPROVE"
  | "REQUEST_CHANGES"
  | "discussion"
  | "merge"
  | "squash"
  | "rebase";
function commentPayload(n: Note) {
  const base: Record<string, unknown> = {
    body: n.body,
    path: n.path,
    side: n.side,
    line: n.line,
  };
  if (n.startLine && n.startLine < n.line) {
    base.start_line = n.startLine;
    base.start_side = n.startSide || n.side;
  }
  return base;
}
export async function publish(
  pr: Pull,
  op: Operation,
  body: string,
  notes: Note[],
  api = request,
) {
  if (!pr.auth) throw Error("请先登录 GitHub CLI");
  const { repo, num, path } = parsePR(pr.url);
  const latest = await api(path, true);
  if (
    latest.head.sha !== pr.sha ||
    latest.base.sha !== pr.baseSha ||
    latest.base.ref !== pr.base ||
    latest.state !== "open"
  )
    throw Error("PR 已更新或关闭，请刷新并重新确认");
  if (op.startsWith("auto_")) {
    if (latest.draft) throw Error("草稿 PR 不能合并");
    const method = op.slice(5) as MergeMethod;
    const { id, methods, reason } = await mergeOptions(pr, api);
    if (reason || !methods.includes(method))
      throw Error(reason || "仓库不支持该合并方式");
    const res = await api("graphql", true, "POST", {
      query: `mutation($input:EnablePullRequestAutoMergeInput!) {
        enablePullRequestAutoMerge(input:$input) {pullRequest {id}}
      }`,
      variables: {
        input: {
          pullRequestId: id,
          expectedHeadOid: pr.sha,
          mergeMethod: method.toUpperCase(),
        },
      },
    });
    if (
      res.errors?.length ||
      res.data?.enablePullRequestAutoMerge?.pullRequest?.id !== id
    )
      throw Error("无法确认是否已启用自动合并，请在 GitHub 核对");
  } else if (["merge", "squash", "rebase"].includes(op)) {
    if (latest.draft) throw Error("草稿 PR 不能合并");
    if (latest.mergeable === false) throw Error("分支存在合并冲突，请刷新");
    // Reviews and required checks can change without either SHA changing.
    const { methods, blocking } = await mergeOptions(pr, api);
    if (!methods.includes(op as MergeMethod))
      throw Error("仓库不支持该合并方式，请刷新");
    if (blocking.length) throw Error(blocking.join(" · ") + "，请刷新");
    const r = await api(path + "/merge", true, "PUT", {
      sha: pr.sha,
      merge_method: op,
    });
    if (!r.merged) throw Error("未合并，请查看 GitHub 分支保护或检查状态");
  } else if (op === "inline") {
    if (notes.length !== 1 || !notes[0].body.trim())
      throw Error("请选择一条有效的行内评论");
    const receipt = await api(path + "/comments", true, "POST", {
      ...commentPayload(notes[0]),
      commit_id: pr.sha,
    });
    if (!receipt?.id)
      throw Error("无法确认评论是否已发布，请先在 GitHub 核对，避免重复提交。");
  } else if (op === "discussion") {
    if (!body.trim()) throw Error("评论为空");
    await api("repos/" + repo + "/issues/" + num + "/comments", true, "POST", {
      body,
    });
  } else {
    if (!body.trim() && op !== "APPROVE") throw Error("请填写审查说明");
    await api(path + "/reviews", true, "POST", {
      event: op,
      body,
      commit_id: pr.sha,
      comments: notes.map(commentPayload),
    });
  }
}
