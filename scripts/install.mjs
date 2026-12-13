import { homedir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { mkdir, readFile, copyFile, rename, lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
const dest = resolve(homedir(), ".gemini/config/plugins/review-workbench");
const files = [
  "assets/logo.svg",
  "dist/app.html",
  "dist/server.mjs",
  "mcp_config.json",
  "plugin.json",
];
const stat = (path) =>
  lstat(path).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
if ((await stat(dest))?.isSymbolicLink())
  throw Error("插件目录是链接，停止安装");
if (await stat(join(dest, "plugin.json"))) {
  if (
    JSON.parse(await readFile(join(dest, "plugin.json"))).name !==
      "review-workbench" ||
    !process.argv.includes("--update")
  )
    throw Error("目录已存在，更新本插件请显式传入 --update");
}
for (const file of files) {
  const path = join(dest, file);
  if ((await stat(dirname(path)))?.isSymbolicLink())
    throw Error("不写入链接目录");
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + "." + process.pid + ".tmp";
  await copyFile(file, tmp);
  const hash = async (f) =>
    createHash("sha256")
      .update(await readFile(f))
      .digest("hex");
  if ((await hash(file)) !== (await hash(tmp))) throw Error("校验失败");
  await rename(tmp, path);
}
console.log("安装并校验完成", dest);
