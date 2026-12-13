import { execFile } from "node:child_process";

export const MAX_CLIPBOARD_LENGTH = 200000;

export type ClipboardRunner = (
  cmd: string,
  args: string[],
  input: Buffer,
) => Promise<void>;

const defaultRunner: ClipboardRunner = (cmd, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { windowsHide: true, timeout: 5000 },
      (err) => {
        if (err) reject(err);
        else resolve();
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });

const PS_CLIPBOARD_SCRIPT =
  "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); $v = [Console]::In.ReadToEnd(); Set-Clipboard -Value $v";

export async function writeSystemClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
  runner: ClipboardRunner = defaultRunner,
): Promise<void> {
  if (text.length > MAX_CLIPBOARD_LENGTH)
    throw Error("复制内容过长，请精简后重试");
  const candidates: Array<{ cmd: string; args: string[]; input: Buffer }> = [];
  if (platform === "win32") {
    const utf8 = Buffer.from(text, "utf8");
    const utf16leBom = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(text, "utf16le"),
    ]);
    candidates.push(
      {
        cmd: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", PS_CLIPBOARD_SCRIPT],
        input: utf8,
      },
      {
        cmd: "pwsh.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", PS_CLIPBOARD_SCRIPT],
        input: utf8,
      },
      { cmd: "clip.exe", args: [], input: utf16leBom },
    );
  } else if (platform === "darwin") {
    candidates.push({ cmd: "pbcopy", args: [], input: Buffer.from(text, "utf8") });
  } else {
    const utf8 = Buffer.from(text, "utf8");
    candidates.push(
      { cmd: "wl-copy", args: [], input: utf8 },
      { cmd: "xclip", args: ["-selection", "clipboard"], input: utf8 },
      { cmd: "xsel", args: ["--clipboard", "--input"], input: utf8 },
    );
  }
  let lastErr: unknown;
  for (const c of candidates) {
    try {
      await runner(c.cmd, c.args, c.input);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw Error(
    lastErr instanceof Error ? "无法写入系统剪贴板" : "当前环境不支持剪贴板写入",
  );
}
