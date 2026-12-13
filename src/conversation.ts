import { spawn } from "node:child_process";
import { delimiter, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import type { Route } from "./types";

export function agyBinary() {
  const leaf = process.platform === "win32" ? "agy.exe" : "agy";
  return [
    ...(process.platform === "win32"
      ? [
          join(
            process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
            "agy",
            "bin",
          ),
        ]
      : []),
    join(homedir(), ".local", "bin"),
    ...(process.env.PATH || "").split(delimiter),
  ]
    .filter((p) => isAbsolute(p) && p !== process.cwd() && !/^[/\\]{2}/.test(p))
    .map((p) => join(p, leaf))
    .find((p) => existsSync(p));
}
export function desktopAddress(env = process.env) {
  const addr = env.ANTIGRAVITY_LS_ADDRESS;
  if (
    !env.ANTIGRAVITY_CSRF_TOKEN ||
    !addr ||
    !/^(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/i.test(addr)
  )
    return "";
  return "http://" + addr + "/product.v1.ConversationService/";
}
// Only the host-provided local service. Never discover processes or forward the token.
export async function desktop(
  method: "CreateConversation" | "GetConversation",
  args: object,
) {
  const base = desktopAddress();
  if (!base) throw Error("宿主未提供桌面会话接口");
  try {
    const r = await fetch(base + method, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": process.env.ANTIGRAVITY_CSRF_TOKEN!,
      },
      body: JSON.stringify(args),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) throw Error();
    const data = await r.json();
    return method === "CreateConversation" ? data.conversation : data;
  } catch {
    throw Error(
      method === "CreateConversation"
        ? "未能确认创建结果，请先在 AGY 中检查，避免重复发送。"
        : "无法同步状态，请到 AGY 查看。",
    );
  }
}
export const validId = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
export function cliArgs(route: Route, previous?: string) {
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--mode",
    "plan",
    "--disable-slash-commands",
    "--settings",
    JSON.stringify({ toolPermission: "strict" }),
    "--print-timeout",
    "3m",
  ];
  if (previous) {
    if (!validId(previous)) throw Error("无效的会话标识");
    args.push("--conversation", previous);
  } else if (route.project) args.push("--project=" + route.project);
  return args;
}
export function cliTurn(
  exe: string,
  route: Route,
  cwd: string,
  previous: string | undefined,
  content: string,
  update: (s: string) => void,
  signal: AbortSignal,
  launch: typeof spawn = spawn,
) {
  return new Promise<{ answer: string; conversation: string }>(
    (resolve, reject) => {
      const env = { ...process.env };
      for (const k of Object.keys(env))
        if (
          /^(ANTIGRAVITY_.*|GH_TOKEN|GITHUB_TOKEN|NODE_OPTIONS|NODE_PATH)$/i.test(
            k,
          )
        )
          delete env[k];
      const child = launch(exe, cliArgs(route, previous), {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: "pipe",
      });
      let line = "",
        answer = "",
        conversation = "",
        size = 0,
        finished = false,
        result = false,
        auth = false;
      const timeout = setTimeout(
        () => fail("回答超时，请缩小问题范围后重试。"),
        190000,
      );
      const abort = () => fail("已停止");
      function finish() {
        finished = true;
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        process.off("exit", kill);
      }
      function kill() {
        if (child.exitCode === null) child.kill();
      }
      function fail(message: string) {
        if (finished) return;
        finish();
        kill();
        reject(Error(message));
      }
      const failed = () =>
        fail(
          auth
            ? "请先在终端运行 agy 完成登录，再重试。"
            : "AGY CLI 未返回有效回答，请检查 agy 登录、项目和版本。",
        );
      function consume(s: string) {
        if (!s.trim() || finished) return;
        let event;
        try {
          event = JSON.parse(s);
        } catch {
          return;
        }
        if (!event || typeof event !== "object") return;
        const step = event.step_update;
        if (
          event.event === "step_update" &&
          step?.step_type === "agent_response" &&
          typeof step.text_delta === "string"
        ) {
          answer = (answer + step.text_delta).slice(0, 48000);
          update(answer);
        }
        if (event.event === "result") {
          const r = event.result;
          if (
            r?.status !== "SUCCESS" ||
            !validId(r.conversation_id) ||
            typeof r.response !== "string" ||
            !r.response.trim()
          )
            return failed();
          conversation = r.conversation_id;
          answer =
            r.response.slice(0, 48000) +
            (r.response.length > 48000 ? "\n[回答已截断]" : "");
          result = true;
        }
      }
      process.once("exit", kill);
      child.once("error", failed);
      child.stdin.on("error", () => {});
      child.stderr.setEncoding("utf8").on("data", (s: string) => {
        if (/login|sign in|unauthenticated|authenticate/i.test(s)) auth = true;
      });
      child.stdout.setEncoding("utf8").on("data", (s: string) => {
        if ((size += s.length) > 8000000) return fail("输出过大，已停止");
        const lines = (line + s).split("\n");
        line = lines.pop()!;
        for (const s of lines) consume(s);
      });
      child.once("close", (code) => {
        consume(line);
        if (finished) return;
        if (code !== 0 || !result) return failed();
        finish();
        resolve({ answer, conversation });
      });
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.end(
        JSON.stringify({ event: "user", message: { content } }) + "\n",
        "utf8",
      );
    },
  );
}
