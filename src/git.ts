import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, resolve, isAbsolute, relative, basename, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readdir, stat, realpath, lstat, readFile } from "node:fs/promises";
import { hash } from "./state";
import { extractHunks, parseDiff } from "./diff";
import type { Mode, FileChange, Repo, Diff } from "./types";

const run = promisify(execFile);
const MAX_TEXT_FILE_BYTES = 512 * 1024;

export function safePath(path: string) {
  if (
    !path ||
    path.includes("\0") ||
    isAbsolute(path) ||
    /^[a-z]:/i.test(path) ||
    path.split(/[\\/]/).some((v) => v === ".." || v === ".git")
  )
    throw Error("无效文件路径");
  return path;
}
export function validSha(sha: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw Error("无效提交编号");
  return sha;
}
async function git(cwd: string, ...args: string[]) {
  try {
    return (
      await run(
        "git",
        [
          "--no-pager",
          "--literal-pathspecs",
          "--no-optional-locks",
          "-c",
          "core.quotepath=false",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "log.showSignature=false",
          ...args,
        ],
        {
          cwd,
          shell: false,
          windowsHide: true,
          encoding: "utf8",
          timeout: 25000,
          maxBuffer: 12 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
            GIT_NO_LAZY_FETCH: "1",
          },
        },
      )
    ).stdout;
  } catch (e: any) {
    throw Error(
      e.code === "ENOENT"
        ? "未找到 Git 或仓库目录"
        : e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          ? "变更过大，无法完整读取"
          : "Git 读取失败 " +
            (e.stderr || "请检查仓库和 Git 环境").slice(0, 260),
    );
  }
}
export async function discover(roots: string[]) {
  const result = new Map<string, Repo>();
  for (const input of new Set(roots)) {
    if (
      !input ||
      !isAbsolute(input) ||
      input.includes("\0") ||
      /^[/\\]{2}/.test(input)
    )
      continue;
    const root = await realpath(input).catch(() => "");
    if (!root || root === resolve(root, "..")) continue;
    const dirs = [root];
    if (root !== homedir())
      for (const d of await readdir(root, { withFileTypes: true }).catch(
        () => [],
      )) {
        if (
          d.isDirectory() &&
          !["node_modules", ".git", "dist"].includes(d.name)
        )
          dirs.push(join(root, d.name));
      }
    for (let i = 0; i < dirs.length; i += 12)
      await Promise.all(
        dirs.slice(i, i + 12).map(async (dir) => {
          if (await stat(join(dir, ".git")).catch(() => false))
            result.set(dir, { dir, name: basename(dir) });
        }),
      );
  }
  return [...result.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}
export async function history(dir: string) {
  const head = await git(dir, "rev-parse", "--verify", "HEAD").catch(() => "");
  if (!head) return [];
  const items = (
    await git(dir, "log", "-20", "-z", "--format=%H%x00%s%x00%an%x00%aI", "--")
  ).split("\0");
  const out = [];
  for (let i = 0; i + 3 < items.length; i += 4)
    out.push({
      sha: items[i],
      title: items[i + 1],
      author: items[i + 2],
      time: items[i + 3],
    });
  return out;
}
export async function remote(dir: string) {
  const url = (
    await git(dir, "remote", "get-url", "origin").catch(() => "")
  ).trim();
  const m =
    /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([a-z0-9_-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  if (!m)
    throw Error("当前仓库的 origin 不是 GitHub 地址，可以直接粘贴 PR 链接");
  return m[1];
}
async function safeFile(dir: string, path: string) {
  const absolute = resolve(dir, safePath(path)),
    actual = await realpath(absolute);
  const rel = relative(dir, actual);
  if (
    isAbsolute(rel) ||
    rel.startsWith(".." + sep) ||
    rel === ".." ||
    actual !== absolute ||
    !(await lstat(absolute)).isFile()
  )
    throw Error("仅支持仓库内的普通文件");
  return absolute;
}
const flags = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--ignore-submodules=dirty",
  "-M",
];
export function parseStats(data: string) {
  const fields = data.split("\0"),
    items = [] as { status: string; old?: string; path: string }[];
  let i = 0;
  while (fields[i]?.startsWith(":")) {
    const status = fields[i++].split(" ").at(-1)![0],
      path = safePath(fields[i++]);
    items.push(
      status === "R" || status === "C"
        ? { status, old: path, path: safePath(fields[i++]) }
        : { status, path },
    );
  }
  const stats = new Map<
    string,
    { plus: number; minus: number; binary: boolean }
  >();
  for (; fields[i]; i++) {
    const [a, b, ...rest] = fields[i].split("\t");
    let path = rest.join("\t");
    if (!path) {
      i += 2;
      path = fields[i];
    }
    stats.set(path, {
      plus: Number(a) || 0,
      minus: Number(b) || 0,
      binary: a === "-",
    });
  }
  return items.map((f) => ({
    ...f,
    ...(stats.get(f.path) ?? { plus: 0, minus: 0, binary: false }),
  }));
}
export async function reviewRefs(dir: string) {
  const raw = await git(
    dir,
    "for-each-ref",
    "--count=250",
    "--format=%(refname)%00%(symref)",
    "refs/heads",
    "refs/remotes",
  );
  return raw.split(/\r?\n/).flatMap((line) => {
    const [ref, symbolic] = line.split("\0");
    return !symbolic && /^refs\/(?:heads|remotes)\//.test(ref) ? [ref] : [];
  });
}
export async function readContextLines(
  dir: string,
  mode: Mode,
  sha: string,
  f: FileChange,
  startLine: number,
  endLine: number,
): Promise<{ lines: { line: number; text: string }[]; totalLines: number }> {
  const path = safePath(f.path);
  let rawText = "";
  if (f.stage === "未暂存" || f.stage === "未跟踪") {
    const abs = await safeFile(dir, path);
    if ((await stat(abs)).size > MAX_TEXT_FILE_BYTES)
      throw Error("文件过大，无法展开上下文");
    const buf = await readFile(abs);
    if (buf.includes(0)) throw Error("二进制文件无法展开上下文");
    rawText = buf.toString("utf8");
  } else {
    const spec =
      f.stage === "已暂存"
        ? ":" + path
        : (mode === "commit" ? validSha(sha) : "HEAD") + ":" + path;
    rawText = await git(dir, "show", spec);
    if (Buffer.byteLength(rawText, "utf8") > MAX_TEXT_FILE_BYTES)
      throw Error("文件过大，无法展开上下文");
    if (rawText.includes("\0")) throw Error("二进制文件无法展开上下文");
  }
  const all = rawText.replace(/\r\n/g, "\n").split("\n");
  if (all.length > 1 && all[all.length - 1] === "") all.pop();
  const s = Math.max(1, startLine);
  const e = Math.min(all.length, Math.max(s, endLine));
  const lines: { line: number; text: string }[] = [];
  for (let n = s; n <= e; n++) lines.push({ line: n, text: all[n - 1] ?? "" });
  return { lines, totalLines: all.length };
}
export async function local(
  dir: string,
  mode: Mode,
  sha = "",
  baseRef = "",
  ignoreWhitespace = false,
) {
  const branch = (await git(dir, "branch", "--show-current")).trim() || "HEAD";
  const head = (
    await git(dir, "rev-parse", "--verify", "HEAD").catch(() => "")
  ).trim();
  let base = "",
    revision = head;
  const groups: { stage: string; args: string[] }[] = [];
  if (mode === "work")
    groups.push(
      { stage: "未暂存", args: ["diff"] },
      { stage: "已暂存", args: ["diff", "--cached"] },
    );
  if (mode === "branch") {
    if (baseRef && !(await reviewRefs(dir)).includes(baseRef))
      throw Error("基准分支已变化，请重新选择");
    for (const ref of baseRef
      ? [baseRef]
      : [
          "refs/heads/main",
          "refs/heads/master",
          "refs/remotes/origin/main",
          "refs/remotes/origin/master",
        ]) {
      const common = (
        await git(dir, "merge-base", ref, "HEAD").catch(() => "")
      ).trim();
      if (common) {
        base = ref.replace(/^refs\/(heads|remotes)\//, "");
        revision = common + head;
        groups.push({
          stage: "分支",
          args: ["diff", validSha(common), validSha(head)],
        });
        break;
      }
    }
    if (!base)
      throw Error(
        baseRef
          ? "找不到与所选分支的共同祖先"
          : "没有找到与 main 或 master 的共同祖先",
      );
  }
  if (mode === "commit") {
    validSha(sha);
    const parent = (
      await git(dir, "rev-parse", "--verify", sha + "^1").catch(() => "")
    ).trim();
    revision = sha;
    base = sha.slice(0, 8);
    groups.push({
      stage: "提交",
      args: parent
        ? ["diff", validSha(parent), sha]
        : ["diff-tree", "-r", "--no-commit-id", "--root", sha],
    });
  }
  const scope = hash(dir, mode, mode === "commit" ? sha : branch);
  const files: FileChange[] = [];
  const readers = new Map<string, (ws?: boolean) => Promise<string>>();
  const signatures = new Map<string, () => Promise<string>>();
  const wsFlag = ignoreWhitespace ? ["-w"] : [];
  for (const { stage, args } of groups) {
    const stats = parseStats(
      await git(
        dir,
        ...args,
        ...flags,
        ...wsFlag,
        "--raw",
        "--numstat",
        "-z",
        "--",
      ),
    );
    const index = new Map<string, string>();
    if (mode === "work" && stats.length) {
      // Batch reads to avoid starting one Git process per changed file on Windows.
      let paths: string[] = [],
        size = 0;
      async function flush() {
        if (!paths.length) return;
        const rows = (
          await git(dir, "ls-files", "--stage", "-z", "--", ...paths)
        ).split("\0");
        for (const row of rows) {
          if (!row) continue;
          const path = row.slice(row.indexOf("\t") + 1);
          index.set(path, (index.get(path) || "") + row + "\0");
        }
        paths = [];
        size = 0;
      }
      for (const f of stats) {
        if (size + f.path.length > 12000) await flush();
        paths.push(f.path);
        size += f.path.length + 4;
      }
      await flush();
    }
    for (const stat of stats) {
      if (
        ignoreWhitespace &&
        stat.status === "M" &&
        !stat.binary &&
        stat.plus === 0 &&
        stat.minus === 0
      ) {
        const patch = await git(
          dir,
          ...args,
          ...flags,
          "-w",
          "--patch",
          "--",
          stat.path,
        );
        if (!patch.trim()) continue;
      }
      const { path, old } = stat,
        id = hash(stage, path);
      const stamp = hash(
        revision,
        stat,
        mode === "work"
          ? await signature(dir, path, stage, index.get(path) || "")
          : "",
      );
      signatures.set(id, async () =>
        hash(revision, stat, await signature(dir, path, stage)),
      );
      files.push({ ...stat, id, stage, stamp });
      readers.set(id, (ws = ignoreWhitespace) =>
        git(
          dir,
          ...args,
          ...flags,
          ...(ws ? ["-w"] : []),
          "--patch",
          "--unified=4",
          "--",
          ...(old ? [old] : []),
          path,
        ),
      );
    }
  }
  if (mode === "work") {
    const names = (
      await git(dir, "ls-files", "--others", "--exclude-standard", "-z", "--")
    )
      .split("\0")
      .filter(Boolean);
    for (const path of names) {
      const stage = "未跟踪",
        id = hash(stage, path);
      const read = async () => {
        const abs = await safeFile(dir, path);
        if ((await stat(abs)).size > 1024 * 1024) return null;
        const buf = await readFile(abs);
        if (buf.includes(0)) return null;
        const s = buf.toString("utf8").replace(/\r\n/g, "\n");
        return s ? s.replace(/\n$/, "").split("\n") : [];
      };
      const lines = await read().catch(() => null);
      const stamp = hash(revision, lines);
      files.push({
        path,
        status: "?",
        stage,
        id,
        plus: lines?.length || 0,
        minus: 0,
        binary: !lines,
        stamp,
      });
      readers.set(id, async () => {
        const rows = await read();
        if (!rows || stamp !== hash(revision, rows))
          throw Error("文件已改变，请刷新");
        return (
          "@@ -0,0 +1," +
          rows.length +
          " @@\n" +
          rows.map((s) => "+" + s).join("\n")
        );
      });
    }
  }
  async function diff(f: FileChange, ws = ignoreWhitespace): Promise<Diff> {
    const uri = await safeFile(dir, f.path)
      .then((abs) => pathToFileURL(abs).href)
      .catch(() => undefined);
    if (f.binary)
      return {
        uri,
        lines: [],
        notice: "二进制文件、链接或过大的未跟踪文件，无法预览",
      };
    const raw = await readers.get(f.id)!(ws);
    if (
      mode === "work" &&
      f.status !== "?" &&
      (await signatures.get(f.id)!()) !== f.stamp
    )
      throw Error("文件已变化，请刷新后继续");
    const lines = parseDiff(raw);
    return {
      uri,
      lines,
      hunks: extractHunks(lines),
      notice: lines.length
        ? undefined
        : "没有可显示的文本差异（重命名、权限或空文件）",
    };
  }
  async function readLines(f: FileChange, startLine: number, endLine: number) {
    if (f.binary || f.status === "D")
      throw Error("已删除或二进制文件无法展开上下文");
    return readContextLines(dir, mode, sha, f, startLine, endLine);
  }
  return {
    branch,
    base,
    dir,
    mode,
    sha: mode === "commit" ? sha : undefined,
    baseRef: mode === "branch" ? baseRef : undefined,
    scope,
    files,
    diff,
    readLines,
  };
}
async function signature(
  dir: string,
  path: string,
  stage: string,
  snapshot?: string,
) {
  const index =
    snapshot ?? (await git(dir, "ls-files", "--stage", "-z", "--", path));
  if (stage === "已暂存") return index;
  const s = await lstat(join(dir, safePath(path))).catch(() => null);
  return [index, s?.mtimeMs, s?.ctimeMs, s?.size];
}
