import { randomUUID } from "node:crypto";
import { identity, checkViewer } from "./auth";
import { activity, metadata, pullFiles } from "./github";
import { parsePR } from "./source";
import { hash } from "./state";
import type { Extra, Pull } from "./types";

type Entry = {
  session: string;
  pr: Pull;
  time: number;
  files?: ReturnType<typeof pullFiles>;
  info?: Promise<Extra>;
};
// Separate from editable snapshots: never hand an incomplete file set to a write tool.
export class PullReads {
  private entries = new Map<string, Entry>();
  private opening = new Map<string, Promise<Entry>>();
  private viewer?: string;
  private generation = 0;
  constructor(
    private api = { identity, activity, metadata, pullFiles, now: Date.now },
  ) {}
  clear() {
    this.generation++;
    this.entries.clear();
    this.opening.clear();
    this.viewer = undefined;
  }
  observe(viewer: string) {
    if (this.viewer !== undefined && viewer !== this.viewer) this.clear();
    this.viewer = viewer;
    this.observedAt = this.api.now();
  }
  private observedAt = 0;
  recentViewer() {
    return this.api.now() - this.observedAt < 5000 ? this.viewer : undefined;
  }
  private guard(version: number) {
    if (version !== this.generation)
      throw Error("GitHub 账号或 PR 已变化，请刷新");
  }
  async open(input: string, reuse?: string) {
    const url = parsePR(input).url;
    const previous = reuse ? this.entries.get(reuse) : undefined;
    if (
      previous &&
      previous.pr.url === url &&
      previous.pr.viewer === this.viewer &&
      this.api.now() - previous.time < 30000
    )
      return previous;
    const existing = this.opening.get(url);
    if (existing) return existing;
    const task = this.fresh(url);
    this.opening.set(url, task);
    try {
      return await task;
    } finally {
      if (this.opening.get(url) === task) this.opening.delete(url);
    }
  }
  private async fresh(url: string): Promise<Entry> {
    const generation = this.generation;
    const viewer = this.viewer ?? (await this.api.identity()).login;
    this.guard(generation);
    const [pr, current] = await Promise.all([
      this.api.metadata(url, !!viewer),
      this.api.identity(),
    ]);
    this.guard(generation);
    if (viewer !== current.login) {
      this.observe(current.login);
      throw Error("GitHub 账号已变化，请同步后重新打开 PR");
    }
    this.observe(viewer);
    pr.viewer = viewer;
    const item = { pr, session: randomUUID(), time: this.api.now() };
    if (this.entries.size >= 8)
      this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(item.session, item);
    return item;
  }
  get(session: string) {
    const item = this.entries.get(session);
    if (!item) throw Error("视图已过期，请刷新");
    return item;
  }
  has(session: string) {
    return this.entries.has(session);
  }
  files(session: string) {
    const item = this.get(session);
    const viewer = item.pr.viewer || "";
    const generation = this.generation;
    return (item.files ??= this.api
      .pullFiles(item.pr, undefined, async () => {
        if (viewer) checkViewer(viewer, (await this.api.identity()).login);
      })
      .then((s) => {
        this.guard(generation);
        if (viewer) s.scope = hash(s.scope, viewer);
        return s;
      })
      .catch((e) => {
        this.entries.delete(session);
        throw e;
      }));
  }
  activity(session: string) {
    const item = this.get(session);
    const generation = this.generation;
    return (item.info ??= this.api
      .activity(item.pr)
      .then((info) => {
        this.guard(generation);
        if (info.warnings.length) item.info = undefined;
        return info;
      })
      .catch((e) => {
        item.info = undefined;
        throw e;
      }));
  }
}
