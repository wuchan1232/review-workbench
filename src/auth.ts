import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Account, LoginFlow } from "./types";

const bin =
  [process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((p) => join(p!, "GitHub CLI", "gh.exe"))
    .find((p) => existsSync(p)) || "gh";
function options() {
  const env = { ...process.env };
  // Scope the app to saved CLI accounts. A shell token would override gh auth switch.
  for (const k of Object.keys(env))
    if (/^(?:GH_TOKEN|GITHUB_TOKEN|GH_DEBUG|GH_FORCE_TTY)$/i.test(k))
      delete env[k];
  return {
    shell: false,
    windowsHide: true,
    encoding: "utf8" as const,
    timeout: 24000,
    maxBuffer: 24 * 1024 * 1024,
    env: {
      ...env,
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_HOST: "github.com",
      GH_PAGER: "cat",
      NO_COLOR: "1",
    },
  };
}
export function gh(args: string[], input?: unknown): Promise<string> {
  return new Promise((ok, fail) => {
    const child = execFile(bin, args, options(), (error, out, stderr) => {
      if (!error) return ok(out);
      const code =
        error.code === "ENOENT"
          ? "missing"
          : /not logged into|not logged in|no accounts/i.test(stderr)
            ? "signedOut"
            : "unavailable";
      fail(
        Object.assign(
          Error(
            "GitHub CLI 请求失败 " +
              (stderr.match(/HTTP \d+/)?.[0] || "请检查网络和账号权限"),
          ),
          { code },
        ),
      );
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ? JSON.stringify(input) : undefined);
  });
}
type Identity = Omit<Account, "saved">;
const user = /^[a-z\d][a-z\d-]{0,38}(?:_[a-z\d-]+)?$/i;
export async function identity(run = gh): Promise<Identity> {
  try {
    const data = await run([
      "auth",
      "status",
      "--hostname",
      "github.com",
      "--json",
      "hosts",
      "--jq",
      "[.hosts[][] | {login,active,state}]",
    ]);
    const rows = JSON.parse(data) as {
      login: string;
      active: boolean;
      state: string;
    }[];
    const active = rows.find((r) => r.active);
    const users = rows
      .filter((r) => r.state === "success" && user.test(r.login))
      .map((r) => r.login);
    if (active?.state === "success" && users.includes(active.login))
      return { state: "connected", login: active.login, users };
    return {
      state: !active?.login
        ? "signedOut"
        : active.state === "timeout"
          ? "unavailable"
          : "expired",
      login: "",
      users,
    };
  } catch (e: any) {
    return {
      state: ["missing", "signedOut"].includes(e.code) ? e.code : "unavailable",
      login: "",
      users: [],
    };
  }
}
export function checkViewer(expected: string, actual: string) {
  if (!expected || expected !== actual)
    throw Error("GitHub 账号已变化或授权失效，请刷新后重新确认");
}
export async function switchUser(login: string, from: string, run = gh) {
  const account = await identity(run);
  if (
    account.login !== from ||
    !user.test(login) ||
    !account.users.includes(login)
  )
    throw Error("账号列表已变化，请刷新");
  await run(["auth", "switch", "--hostname", "github.com", "--user", login]);
  checkViewer(login, (await identity(run)).login);
}
export function codeFrom(text: string) {
  return /one-time code(?:\s*:\s*|\s*\()([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(
    text,
  )?.[1];
}
type Attempt = LoginFlow & { stop: () => void };
let attempt: Attempt | undefined;
export function loggingIn() {
  return attempt?.state === "waiting";
}
export function login(
  action: "begin" | "poll" | "cancel",
  id?: string,
): LoginFlow {
  if (action === "begin") {
    if (loggingIn()) throw Error("已有登录在进行，请先完成或取消");
    const child = execFile(
      bin,
      [
        "auth",
        "login",
        "--hostname",
        "github.com",
        "--web",
        "--skip-ssh-key",
        "--clipboard=false",
      ],
      { ...options(), timeout: 900000, maxBuffer: 65536 },
    );
    const item: Attempt = {
      id: randomUUID(),
      state: "waiting",
      stop: () => {
        child.kill();
      },
    };
    attempt = item;
    let buffer = "";
    function receive(chunk: string) {
      if (item.state !== "waiting" || item.code) return;
      buffer = (buffer + chunk).slice(-1000);
      item.code = codeFrom(buffer);
      if (item.code) buffer = "";
    }
    child.stdin?.end();
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
    const finish = (success: boolean) => {
      item.code = undefined;
      item.state = success ? "done" : "failed";
      buffer = "";
    };
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
    id = item.id;
  }
  if (!attempt || attempt.id !== id) throw Error("登录请求已过期，请重试");
  if (action === "cancel" && loggingIn()) {
    attempt.stop();
    attempt.state = "failed";
    attempt.code = undefined;
  }
  const { state, code } = attempt;
  return { id: attempt.id, state, code };
}
process.once("exit", () => {
  if (loggingIn()) attempt?.stop();
});
