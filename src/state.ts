import {
  mkdir,
  readFile,
  writeFile,
  rename,
  unlink,
  open,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { Progress, Summary, Preferences } from "./types";
export const hash = (...args: unknown[]) =>
  createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 32);
type Data = {
  preferences?: Preferences;
  projectFolders?: Record<string, string[]>;
  routes?: Record<string, import("./types").Route>;
  thread?: { conversation?: string; turns: import("./types").Exchange[] };
  last: string;
  saved: Summary[];
  recent?: Summary[];
  views: Record<string, Progress>;
};
export function blank(): Progress {
  return { notes: {}, done: {}, text: {} };
}
export class Store {
  file: string;
  queue = Promise.resolve();
  constructor(public dir: string) {
    this.file = join(dir, "state.json");
  }
  async read(): Promise<Data> {
    try {
      const v = JSON.parse(await readFile(this.file, "utf8"));
      if (!v.views || !Array.isArray(v.saved)) throw Error();
      return v;
    } catch (e: any) {
      if (e.code === "ENOENT") return { last: "", saved: [], views: {} };
      throw Error("state.json 无法读取，已保留原文件。");
    }
  }
  change<T>(fn: (d: Data) => T) {
    const p = this.queue.then(async () => {
      await mkdir(this.dir, { recursive: true });
      const lock = this.file + ".lock";
      for (let n = 0; ; n++) {
        try {
          const h = await open(lock, "wx");
          await h.close();
          break;
        } catch (e: any) {
          if (e.code !== "EEXIST" || n >= 100)
            throw Error("无法锁定草稿，请稍后重试");
          const s = await stat(lock).catch(() => null);
          if (s && Date.now() - s.mtimeMs > 30000)
            await unlink(lock).catch(() => {});
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      try {
        const data = await this.read(),
          v = fn(data);
        const tmp = this.file + "." + randomUUID();
        await writeFile(tmp, JSON.stringify(data), {
          mode: 0o600,
          flush: true,
        });
        await rename(tmp, this.file);
        return v;
      } finally {
        await unlink(lock).catch(() => {});
      }
    });
    this.queue = p.then(
      () => {},
      () => {},
    );
    return p;
  }
}
