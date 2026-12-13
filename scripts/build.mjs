import { build } from "esbuild";
import { readFile } from "node:fs/promises";
const html = await readFile("dist/app.html", "utf8");
if (
  Buffer.byteLength(html) >= 2 ** 21 ||
  /<script[^>]*\bsrc=|<link\s[^>]*href=|<img\s[^>]*src="https?:/i.test(html)
)
  throw Error("检查单文件资源和 2 MiB 上限");
await build({
  entryPoints: ["src/server.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "dist/server.mjs",
  minify: true,
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url)",
  },
});
