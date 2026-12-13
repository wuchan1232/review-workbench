import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { name, version } from "../plugin.json";
import { Store, blank, hash } from "./state";
import { forViewer, samePR, visit } from "./inbox";
import {
  revisionKey,
  selectReview,
  verifyReviewAnchors,
  type InlineTarget,
} from "./review-batch";
import { discover, history, local, remote, reviewRefs } from "./git";
import { Chats, context, localContext, type LocalSnapshot } from "./threads";
import { PullReads } from "./reads";
import { ReplyTickets } from "./inline-replies";
import { MetadataTickets, metadataChange, labelCatalog } from "./metadata";
import { pullStack } from "./stack";
import { request as readGitHub } from "./github";
import {
  pull,
  activity,
  list,
  dashboard,
  publish,
  mergeOptions,
  fetchFileLines,
  fetchCommitFiles,
  resolveThread,
} from "./github";
import { login, loggingIn, identity, switchUser, checkViewer } from "./auth";
import { writeSystemClipboard } from "./clipboard";
import { searchGitHubPRs } from "./pr-search";
import { request as searchApi } from "./github";
import { defaults, sections, type Section } from "./types";
import type { Repo, Note, Progress, Pull, Summary, FileChange, Diff } from "./types";

const data = process.argv.find((a) => a.startsWith("--data-dir="))?.slice(11);
if (!data || !isAbsolute(data)) throw Error("需要 --data-dir 绝对路径");
const store = new Store(data);
const server = new McpServer(
  { name, version },
  { capabilities: { resources: {} } },
);
const resourceUri = "ui://review-workbench/app.html",
  mimeType = "text/html;profile=mcp-app",
  title = "代码审查";
server.registerResource(
  "review-workbench",
  resourceUri,
  { mimeType, _meta: { ui: { prefersBorder: false } } },
  async () => ({
    contents: [
      {
        uri: resourceUri,
        mimeType,
        text: await readFile(new URL("./app.html", import.meta.url), "utf8"),
      },
    ],
  }),
);

const secureKey = randomUUID();
server.registerTool(
  "open_review_workbench",
  {
    title,
    description: "打开本地 Git 与 GitHub PR 代码审查工作台。",
    inputSchema: {},
    _meta: {
      ui: { resourceUri },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "global", title },
          { type: "aux_pane", title, hideFloatingComposer: true },
        ],
      },
    },
  },
  async () => ({
    content: [
      { type: "text", text: "代码审查 · 本地变更、最近提交及 GitHub PR。" },
    ],
    structuredContent: { mode: "work", key: secureKey, version },
  }),
);

function tool<T extends z.ZodRawShape>(
  name: string,
  params: T,
  fn: (args: z.infer<z.ZodObject<T>>) => Promise<unknown>,
) {
  const schema = z.object(params).strict();
  server.registerTool(
    "rw_" + name,
    { inputSchema: schema, _meta: { ui: { visibility: ["app"] } } },
    (async (args: unknown) => {
      try {
        const value = await fn(schema.parse(args));
        return {
          structuredContent: { value },
          content: [{ type: "text", text: "已完成" }],
        };
      } catch (e) {
        return {
          isError: true,
          content: [
            { type: "text", text: e instanceof Error ? e.message : "操作失败" },
          ],
        };
      }
    }) as any,
  );
}
const reads = new PullReads();
const metadataTickets = new MetadataTickets();
const replyTickets = new ReplyTickets();
const repos = new Map<string, Repo>();
function allowed(dir: string) {
  if (!repos.has(dir)) throw Error("请先选择仓库");
  return dir;
}
const dir = z.string().max(2048),
  url = z.string().max(2048),
  id = z.string().regex(/^[a-f0-9]{32}$/),
  session = z.uuid(),
  sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
type Snapshot = (
  | Awaited<ReturnType<typeof local>>
  | Awaited<ReturnType<typeof pull>>
  | (Awaited<ReturnType<typeof fetchCommitFiles>> & {
      scope: string;
      branch: string;
      base?: string;
    })
) & {
  pr?: Pull;
  dir?: string;
  mode?: "work" | "branch" | "commit";
  sha?: string;
  readLines?: (
    f: FileChange,
    startLine: number,
    endLine: number,
  ) => Promise<{ lines: { line: number; text: string }[]; totalLines: number }>;
  diff: (f: FileChange, ignoreWhitespace?: boolean) => Promise<Diff>;
};
const cache = new Map<string, Snapshot>();
function current(key: string) {
  const v = cache.get(key);
  if (!v) throw Error("视图已过期，请刷新");
  return v;
}
function requirePR(key: string) {
  const pr = current(key).pr;
  if (!pr) throw Error("未打开 PR");
  return pr;
}
async function snapshot(v: Snapshot) {
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  const session = randomUUID();
  cache.set(session, v);
  const { diff, readLines, ...info } = v;
  return {
    ...info,
    session,
    progress: (await store.read()).views[v.scope] || blank(),
  };
}
const sectionSchema = z.enum(Object.keys(sections) as [Section, ...Section[]]);
tool(
  "preferences",
  {
    mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
    compact: z.boolean().optional(),
    visible: z.array(sectionSchema).max(7).optional(),
    sectionOrder: z.array(sectionSchema).max(7).optional(),
    instructions: z.string().max(4000).optional(),
    diffMode: z.enum(["unified", "split"]).optional(),
    wordWrap: z.boolean().optional(),
    wordDiff: z.boolean().optional(),
    hideWhitespace: z.boolean().optional(),
    collapseGenerated: z.boolean().optional(),
    fileTreeWidth: z.number().int().min(180).max(520).optional(),
    fileTreeOpen: z.boolean().optional(),
  },
  async (patch) =>
    store.change((d) => {
      d.preferences = { ...defaults, ...d.preferences, ...patch };
      return d.preferences;
    }),
);
tool("init", { folder: dir.optional() }, async ({ folder }) => {
  const { last, preferences } = await store.read();
  const roots: string[] = [];
  if (folder) {
    if (!isAbsolute(folder) || /^[/\\]{2}/.test(folder))
      throw Error("请输入本地绝对路径");
    roots.push(folder);
  } else {
    if (server.server.getClientCapabilities()?.roots) {
      const res = await server.server
        .listRoots(undefined, { timeout: 2500 })
        .catch(() => null);
      for (const root of res?.roots || [])
        if (root.uri.startsWith("file:///"))
          roots.push(fileURLToPath(root.uri));
    }
    if (last) roots.push(last);
    const cwd = process.cwd();
    if (
      ![
        homedir(),
        resolve(fileURLToPath(new URL("../", import.meta.url))),
      ].includes(cwd)
    )
      roots.push(cwd);
  }
  const found = await discover(roots);
  if (folder && !found.length) throw Error("此目录及一级子目录没有 Git 仓库");
  for (const r of found) repos.set(r.dir, r);
  return {
    repos: [...repos.values()],
    preferences: { ...defaults, ...preferences },
    last: folder ? found[0].dir : last,
    saved: [],
    auth: false,
  };
});
tool("log", { dir }, async (a) => history(allowed(a.dir)));
tool("review_refs", { dir }, async (a) => reviewRefs(allowed(a.dir)));
tool(
  "local",
  {
    dir,
    mode: z.enum(["work", "branch", "commit"]),
    sha: sha.optional(),
    baseRef: z.string().max(500).optional(),
    ignoreWhitespace: z.boolean().optional(),
  },
  async (a) => {
    const s = await local(
      allowed(a.dir),
      a.mode,
      a.sha,
      a.baseRef,
      !!a.ignoreWhitespace,
    );
    await store.change((d) => {
      d.last = a.dir;
    });
    return snapshot(s);
  },
);
let changing = false;
async function exclusive<T>(job: () => Promise<T>) {
  if (changing || loggingIn()) throw Error("请等待当前登录或提交完成");
  changing = true;
  try {
    return await job();
  } finally {
    changing = false;
  }
}
tool("account", {}, async () => {
  const account = await identity();
  reads.observe(account.login);
  const data = await store.read();
  return {
    ...account,
    saved: forViewer(data.saved, account.login),
    recent: forViewer(data.recent || [], account.login),
  };
});
tool(
  "login",
  {
    key: z.uuid(),
    action: z.enum(["begin", "poll", "cancel"]),
    id: z.uuid().optional(),
  },
  async (a) => {
    ensureUI(a.key);
    if (a.action === "begin" && changing) throw Error("操作中，请稍后登录");
    if (a.action === "begin") {
      reads.clear();
      metadataTickets.clear();
      replyTickets.clear();
    }
    return login(a.action, a.id);
  },
);
const username = z.string().max(100);
tool(
  "pr_search",
  {
    key: z.uuid(),
    viewer: username,
    query: z.string().max(256),
    page: z.number().int().min(1).max(50),
  },
  async (a) => {
    ensureUI(a.key);
    if (changing) throw Error("GitHub 账号切换中，请稍后重试");
    checkViewer(a.viewer, (await identity()).login);
    const result = await searchGitHubPRs(a.query, a.page, searchApi);
    if (changing) throw Error("GitHub 账号切换中，请稍后重试");
    checkViewer(a.viewer, (await identity()).login);
    return result;
  },
);
tool("switch", { key: z.uuid(), user: username, from: username }, async (a) => {
  ensureUI(a.key);
  return exclusive(async () => {
    reads.clear();
    await switchUser(a.user, a.from);
    reads.clear();
    metadataTickets.clear();
    replyTickets.clear();
    pending.clear();
    return true;
  });
});
tool(
  "dashboard",
  {
    sections: z.array(sectionSchema).max(7).optional(),
    user: username,
    repo: z.string().max(150).optional(),
    dir: dir.optional(),
  },
  async (a) => {
    const repo =
      a.repo || (a.dir ? await remote(allowed(a.dir)).catch(() => "") : "");
    return dashboard(
      a.user,
      repo,
      (a.sections ?? defaults.visible).filter((k) => k !== "recent"),
      reads.recentViewer(),
    );
  },
);
tool(
  "list",
  {
    dir: dir.optional(),
    repo: z.string().max(150).optional(),
    group: z.enum(["current", "mine", "requested"]),
  },
  async (a) => {
    const origin =
      a.group === "current"
        ? a.repo || (await remote(allowed(a.dir || "")))
        : "";
    const viewer = (await identity()).login;
    const rows = await list(a.group, origin, !!viewer, viewer);
    if (viewer) checkViewer(viewer, (await identity()).login);
    return rows;
  },
);
function favorite(items: Summary[], pr: Pull, keep: boolean) {
  const { url, title, author, time } = pr;
  const owner = pr.viewer || "";
  const rest = items.filter(
    (x) => !samePR(x.url, url) || (x.owner || "") !== owner,
  );
  return keep ? [{ url, title, author, time, owner }, ...rest] : rest;
}
tool("overview", { url, reuse: session.optional() }, async (a) => {
  const { pr, session } = await reads.open(a.url, a.reuse);
  return { pr, session };
});
tool("files", { session, save: z.boolean().optional() }, async (a) => {
  const s = await reads.files(a.session);
  if (a.save)
    await store.change((d) => {
      d.saved = favorite(d.saved, s.pr, true);
    });
  return snapshot(s);
});
tool("pr", { url, save: z.boolean() }, async (a) => {
  const viewer = (await identity()).login;
  const s = await pull(a.url, !!viewer);
  if (viewer) {
    checkViewer(viewer, (await identity()).login);
    s.scope = hash(s.scope, viewer);
  }
  s.pr.viewer = viewer;
  if (a.save)
    await store.change((d) => {
      d.saved = favorite(d.saved, s.pr, true);
    });
  return snapshot(s);
});
tool("pr_commit", { session, sha }, async (a) => {
  const v = current(a.session);
  const pr = requirePR(a.session);
  if (pr.auth && pr.viewer) checkViewer(pr.viewer, (await identity()).login);
  const c = await fetchCommitFiles(pr, a.sha);
  const commitSnap = await snapshot({
    ...c,
    scope: hash(v.scope, a.sha),
    branch: a.sha.slice(0, 8),
    base: v.base,
  });
  return { session: commitSnap.session, files: commitSnap.files };
});
// Record a visit only after the UI accepted a complete snapshot. An abandoned
// preview or a stale response from another PR must not enter the history.
tool("visit", { session }, async (a) => {
  const pr = requirePR(a.session);
  const viewer = pr.viewer || "";
  return store.change((d) => {
    d.recent = visit(d.recent || [], pr, viewer);
    return forViewer(d.recent, viewer);
  });
});
tool("favorite", { session, keep: z.boolean() }, async (a) => {
  const pr = requirePR(a.session);
  return store.change((d) => {
    d.saved = favorite(d.saved, pr, a.keep);
    return forViewer(d.saved, pr.viewer || "");
  });
});
tool("activity", { session }, async (a) =>
  reads.has(a.session)
    ? reads.activity(a.session)
    : activity(requirePR(a.session)),
);
tool("pull_stack", { session }, async (a) => {
  const pr = requirePR(a.session);
  if (pr.auth && pr.viewer) checkViewer(pr.viewer, (await identity()).login);
  const stack = await pullStack(pr, readGitHub);
  if (pr.auth && pr.viewer) checkViewer(pr.viewer, (await identity()).login);
  return stack;
});
function file(v: Snapshot, key: string) {
  const f = v.files.find((x) => x.id === key);
  if (!f) throw Error("文件已变化，请刷新");
  return f;
}
tool(
  "diff",
  {
    session,
    file: id,
    offset: z.number().int().min(0).default(0),
    ignoreWhitespace: z.boolean().optional(),
  },
  async (a) => {
    const v = current(a.session),
      f = file(v, a.file);
    const diff = await v.diff(f, a.ignoreWhitespace);
    const lines = [];
    let len = 0;
    for (const row of diff.lines.slice(a.offset)) {
      const text = row.text.slice(0, 12000);
      lines.push({
        ...row,
        text: text.length < row.text.length ? text + "… [此行有截断]" : text,
      });
      len += text.length;
      if (len > 80000 || lines.length >= 1200) break;
    }
    return { ...diff, lines, total: diff.lines.length };
  },
);
tool(
  "file_lines",
  {
    session,
    file: id,
    startLine: z.number().int().min(1).max(200000),
    endLine: z.number().int().min(1).max(200000),
  },
  async (a) => {
    if (a.endLine < a.startLine || a.endLine - a.startLine > 400)
      throw Error("一次最多展开 400 行上下文");
    const v = current(a.session);
    const f = file(v, a.file);
    if (v.pr) {
      if (v.pr.auth && v.pr.viewer)
        checkViewer(v.pr.viewer, (await identity()).login);
      return fetchFileLines(v.pr, f.path, a.startLine, a.endLine);
    }
    if (v.readLines) return v.readLines(f, a.startLine, a.endLine);
    throw Error("当前视图不支持展开上下文行");
  },
);
const chats = new Chats(store);
const target = z
  .object({
    engine: z.enum(["cli", "desktop"]),
    folder: dir,
    project: z.string().max(128),
  })
  .strict();
const question = {
  question: z.string().max(16000),
  review: z.boolean(),
  checks: z
    .array(z.object({ name: z.string().max(256), state: z.string().max(64) }))
    .max(20),
};
const fromApp = { key: z.uuid(), session };
async function metadataViewer(session: string, pr: Pull) {
  if (!pr.auth || !pr.viewer || requirePR(session) !== pr)
    throw Error("请先刷新并核对当前 PR");
  checkViewer(pr.viewer, (await identity()).login);
}
tool(
  "thread_resolve",
  {
    ...fromApp,
    threadId: z.string().min(1).max(128),
    resolve: z.boolean(),
  },
  async (a) => {
    ensureUI(a.key);
    return exclusive(async () => {
      const pr = requirePR(a.session);
      await metadataViewer(a.session, pr);
      reads.clear();
      try {
        const res = await resolveThread(pr, a.threadId, a.resolve);
        await metadataViewer(a.session, pr);
        return res;
      } finally {
        reads.clear();
      }
    });
  },
);
tool(
  "reply_prepare",
  {
    ...fromApp,
    root: z.string().regex(/^[1-9]\d{0,15}$/),
    body: z.string().max(10000),
  },
  async (a) => {
    ensureUI(a.key);
    return exclusive(async () => {
      const pr = requirePR(a.session);
      await metadataViewer(a.session, pr);
      const preview = await replyTickets.prepare(a.session, pr, a.root, a.body);
      await metadataViewer(a.session, pr);
      return preview;
    });
  },
);
tool("reply_confirm", { ...fromApp, ticket: z.uuid() }, async (a) => {
  ensureUI(a.key);
  return exclusive(async () => {
    const pr = requirePR(a.session);
    await metadataViewer(a.session, pr);
    reads.clear();
    try {
      return await replyTickets.confirm(a.session, pr, a.ticket, () =>
        metadataViewer(a.session, pr),
      );
    } finally {
      reads.clear();
    }
  });
});
tool("metadata_catalog", fromApp, async (a) => {
  ensureUI(a.key);
  const pr = requirePR(a.session);
  await metadataViewer(a.session, pr);
  const result = await labelCatalog(pr);
  await metadataViewer(a.session, pr);
  return result;
});
tool("metadata_prepare", { ...fromApp, change: metadataChange }, async (a) => {
  ensureUI(a.key);
  return exclusive(async () => {
    const pr = requirePR(a.session);
    await metadataViewer(a.session, pr);
    const result = await metadataTickets.prepare(a.session, pr, a.change);
    await metadataViewer(a.session, pr);
    return result;
  });
});
tool("metadata_confirm", { ...fromApp, ticket: z.uuid() }, async (a) => {
  ensureUI(a.key);
  return exclusive(async () => {
    const pr = requirePR(a.session);
    await metadataViewer(a.session, pr);
    reads.clear();
    try {
      return await metadataTickets.confirm(a.session, pr, a.ticket, () =>
        metadataViewer(a.session, pr),
      );
    } finally {
      reads.clear();
    }
  });
});
function chatPR(a: { key: string; session: string }) {
  ensureUI(a.key);
  return requirePR(a.session);
}
function localSnap(a: { key: string; session: string }): LocalSnapshot {
  ensureUI(a.key);
  const v = current(a.session);
  if (v.pr || !v.dir || !v.mode) throw Error("当前视图不是本地审阅");
  allowed(v.dir);
  return v as LocalSnapshot;
}
tool("chat_state", fromApp, async (a) => chats.state(chatPR(a)));
tool("chat_route", { ...fromApp, route: target }, async (a) =>
  chats.choose(chatPR(a), a.route),
);
tool("chat_stop", { ...fromApp, route: target }, async (a) => {
  const pr = chatPR(a);
  chats.stop(pr, a.route);
  return true;
});
tool("chat_context", { ...fromApp, ...question }, async (a) =>
  context(chatPR(a), current(a.session), a),
);
tool("chat_start", { ...fromApp, ...question, route: target }, async (a) => {
  const pr = chatPR(a);
  if (pr.auth) checkViewer(pr.viewer || "", (await identity()).login);
  return chats.start(pr, current(a.session), a.route, a);
});
tool("local_chat_state", fromApp, async (a) => chats.localState(localSnap(a)));
tool("local_chat_route", { ...fromApp, route: target }, async (a) =>
  chats.localChoose(localSnap(a), a.route),
);
tool("local_chat_stop", { ...fromApp, route: target }, async (a) => {
  chats.localStop(localSnap(a), a.route);
  return true;
});
tool("local_chat_context", { ...fromApp, ...question }, async (a) =>
  localContext(localSnap(a), a),
);
tool(
  "local_chat_start",
  { ...fromApp, ...question, route: target },
  async (a) => chats.localStart(localSnap(a), a.route, a),
);
const field = z.enum(["review", "discussion", "agent", "question"]);
const side = z.enum(["LEFT", "RIGHT"]);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("done"), file: id, checked: z.boolean() }),
  z.object({
    kind: z.literal("note"),
    inReview: z.boolean().optional(),
    file: id,
    body: z.string().max(10000),
    line: z.number().int().positive(),
    side,
    startLine: z.number().int().positive().optional(),
    startSide: side.optional(),
    code: z.string().max(1000),
  }),
  z.object({ kind: z.literal("remove"), key: id }),
  z.object({ kind: z.literal("text"), field, body: z.string().max(16000) }),
]);
tool("save", { session, change }, async ({ session, change: c }) => {
  const v = current(session);
  return store.change((d) => {
    const p = (d.views[v.scope] ??= blank());
    if (c.kind === "text") p.text[c.field] = c.body;
    else if (c.kind === "remove") delete p.notes[c.key];
    else {
      const f = file(v, c.file);
      if (c.kind === "done") {
        if (c.checked) p.done[f.id] = f.stamp;
        else delete p.done[f.id];
      } else {
        const key = hash(c.file, f.stamp, c.line, c.side);
        if (!c.body.trim()) delete p.notes[key];
        else {
          const hasRange =
            c.startLine !== undefined && c.startLine < c.line;
          p.notes[key] = {
            ...(v.pr && c.inReview ? { reviewFor: revisionKey(v.pr) } : {}),
            file: c.file,
            stamp: f.stamp,
            path: f.path,
            stage: f.stage,
            side: c.side,
            line: c.line,
            ...(hasRange
              ? { startLine: c.startLine, startSide: c.startSide || c.side }
              : {}),
            body: c.body,
            code: c.code,
          };
        }
        return { key };
      }
    }
    return {};
  });
});
tool(
  "progress",
  { session },
  async (a) => (await store.read()).views[current(a.session).scope] || blank(),
);
tool("merge_options", { session }, async ({ session }) => {
  const pr = requirePR(session);
  checkViewer(pr.viewer || "", (await identity()).login);
  const { methods, reason, blocking, notices } = await mergeOptions(pr);
  return { methods, reason, blocking, notices };
});
const operation = z.enum([
  "inline",
  "auto_merge",
  "auto_squash",
  "auto_rebase",
  "COMMENT",
  "APPROVE",
  "REQUEST_CHANGES",
  "discussion",
  "merge",
  "squash",
  "rebase",
]);
type Pending = {
  target?: InlineTarget;
  session: string;
  op: z.infer<typeof operation>;
  notes: Note[];
  body: string;
  expires: number;
  digest: string;
};
const pending = new Map<string, Pending>();
function ensureUI(key: string) {
  if (key !== secureKey) throw Error("请从 Antigravity 的代码审查入口重新打开");
}
function review(
  p: Progress,
  v: Snapshot,
  op: Pending["op"],
  target?: InlineTarget,
) {
  const { notes, body } = selectReview(p, v, op, target);
  return { notes, body, digest: hash(notes, body) };
}
tool(
  "prepare",
  {
    key: z.uuid(),
    session,
    op: operation,
    target: z
      .object({ file: id, side, line: z.number().int().positive() })
      .strict()
      .optional(),
  },
  async (a) => {
    ensureUI(a.key);
    const v = current(a.session),
      pr = requirePR(a.session);
    checkViewer(pr.viewer || "", (await identity()).login);
    const submission = review(
      (await store.read()).views[v.scope] || blank(),
      v,
      a.op,
      a.target,
    );
    if (a.op === "inline" && submission.notes.length !== 1)
      throw Error("行内评论已变化，请检查草稿。");
    if (submission.notes.length)
      await verifyReviewAnchors(submission.notes, v.files, v.diff);
    const ticket = randomUUID();
    for (const [k, x] of pending)
      if (x.expires < Date.now() || x.session === a.session) pending.delete(k);
    pending.set(ticket, {
      target: a.target,
      ...submission,
      session: a.session,
      op: a.op,
      expires: Date.now() + 120000,
    });
    return { ticket, ...submission };
  },
);
tool("confirm", { key: z.uuid(), ticket: z.uuid() }, async (a) => {
  ensureUI(a.key);
  const job = pending.get(a.ticket);
  pending.delete(a.ticket);
  if (!job || Date.now() > job.expires) throw Error("确认已失效，请重试");
  const v = current(job.session),
    pr = requirePR(job.session);
  if (
    job.digest !==
    review(
      (await store.read()).views[v.scope] || blank(),
      v,
      job.op,
      job.target,
    ).digest
  )
    throw Error("草稿已变化，请重新确认");
  await exclusive(async () => {
    checkViewer(pr.viewer || "", (await identity()).login);
    reads.clear();
    await publish(pr, job.op, job.body, job.notes);
    reads.clear();
  });
  return store
    .change((d) => {
      const p = (d.views[v.scope] ??= blank());
      if (job.digest === review(p, v, job.op, job.target).digest) {
        if (job.op === "discussion") p.text.discussion = "";
        if (
          ["COMMENT", "REQUEST_CHANGES", "APPROVE", "inline"].includes(job.op)
        ) {
          if (job.op !== "inline") p.text.review = "";
          for (const n of job.notes)
            delete p.notes[hash(n.file, n.stamp, n.line, n.side)];
        }
      }
      return p;
    })
    .catch(() => {
      throw Error("GitHub 已收到请求，但无法清空本地草稿，请勿重复提交");
    });
});
tool(
  "clipboard_copy",
  { text: z.string().max(200000) },
  async ({ text }) => {
    await writeSystemClipboard(text);
    return { ok: true };
  },
);
await server.connect(new StdioServerTransport());
