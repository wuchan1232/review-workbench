import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
export function fixture() {
  const parent = realpathSync.native(
      mkdtempSync(join(tmpdir(), "审查 工作台-")),
    ),
    dir = join(parent, "前端 application"),
    data = join(parent, "数据 目录");
  mkdirSync(join(dir, "src"), { recursive: true });
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Tester",
        "-c",
        "user.email=example@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=NUL",
        ...args,
      ],
      { cwd: dir, encoding: "utf8", windowsHide: true },
    );
  const file = join(dir, "src", "主页.ts");
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  writeFileSync(
    file,
    'export const title = "欢迎"\r\nexport const count = 0\r\n',
  );
  git("add", ".");
  git("commit", "-qm", "创建工作台");
  git("switch", "-qc", "feature/review");
  writeFileSync(
    file,
    'export const title = "欢迎"\r\nexport const count = 1\r\n',
  );
  git("commit", "-qam", "更新数量");
  writeFileSync(
    file,
    'export const title = "工作台"\r\nexport const count = 2\r\n',
  );
  git("add", ".");
  writeFileSync(
    file,
    'export const title = "代码审查"\r\nexport const count = 3\r\nexport function isReady() { return count > 0 }\r\n',
  );
  writeFileSync(join(dir, "-danger.txt"), "字面量文件");
  return { dir, data, parent, git, file };
}
export async function client({ parent, data }, path = process.cwd()) {
  const {
    mcpServers: { review },
  } = JSON.parse(readFileSync(join(path, "mcp_config.json")));
  const c = new Client(
    { name: "test-host", version: "1" },
    { capabilities: { roots: {} } },
  );
  c.setRequestHandler(ListRootsRequestSchema, async () => ({
    roots: [{ uri: pathToFileURL(parent).href }],
  }));
  await c.connect(
    new StdioClientTransport({
      command: review.command,
      cwd: parent,
      args: review.args.map((a) =>
        a
          .replace("${PLUGIN_ROOT}", resolve(path))
          .replace("${PLUGIN_DATA}", data),
      ),
    }),
  );
  return c;
}
