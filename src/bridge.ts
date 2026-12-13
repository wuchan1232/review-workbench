import {
  App,
  applyHostStyleVariables,
  applyDocumentTheme,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import { name, version } from "../plugin.json";
export const app = new App({ name, version }, {}, { autoResize: false });
export let key = "";
function theme(ctx: ReturnType<typeof app.getHostContext>) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}
export async function connect() {
  app.ontoolinput = () => {};
  app.ontoolresult = (r) => {
    key = String(r.structuredContent?.key || "");
  };
  app.onhostcontextchanged = theme;
  await app.connect();
  theme(app.getHostContext());
}
let active = 0;
const queue: (() => void)[] = [];
export async function call<T>(
  name: string,
  args: Record<string, unknown> = {},
  current?: () => boolean,
): Promise<T> {
  await new Promise<void>((resolve) => {
    const next = () => {
      active++;
      resolve();
    };
    if (active < 4) next();
    else queue.push(next);
  });
  try {
    if (current && !current()) throw Error("已切换视图");
    const res = await app.callServerTool({
      name: "rw_" + name,
      arguments: args,
    });
    if (res.isError)
      throw Error(
        res.content?.find((c) => c.type === "text")?.text || "操作失败",
      );
    if (!res.structuredContent) throw Error("未收到数据，请重新打开代码审查");
    return res.structuredContent.value as T;
  } finally {
    active--;
    queue.shift()?.();
  }
}
export async function openFile(uri: string) {
  try {
    const res = await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane" as never,
        params: { tabType: "fileView", uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (!res.isError) return;
  } catch {}
  throw Error("当前视图无法打开此文件，请从会话侧栏或工作区访问");
}
