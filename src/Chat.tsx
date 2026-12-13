import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import "./chat.css";
import { DockOptions, useChatDock } from "./ChatDock";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Folder,
  Laptop,
  SlidersHorizontal,
  MessageCircle,
  MessageSquare,
  Minus,
  Plus,
  Square,
  X,
} from "lucide-react";
import type { ChatState, Route, Repo, Extra, ReviewFinding } from "./types";
import { app, call, key } from "./bridge";
import { renderMarkdown } from "./Pull";
import { parseReviewFindings } from "./findings";
import { address } from "./source";

export function request(question: string, review: boolean, info?: Extra) {
  return {
    question,
    review,
    checks: (info?.checks || []).slice(0, 20).map((c) => ({
      name: c.name.slice(0, 256),
      state: c.state.slice(0, 64),
    })),
  };
}
const name = (r: Route) =>
  r.project || r.folder.split(/[/\\]/).at(-1) || "临时聊天";
export function QuestionInput({
  value,
  edit,
  locked,
  submit,
  continuing = false,
  placeholder,
}: {
  continuing?: boolean;
  value: string;
  edit: (s: string) => void;
  locked: boolean;
  submit: () => void;
  placeholder?: string;
}) {
  return (
    <textarea
      id="pr-question"
      className="grow"
      rows={1}
      aria-label="就此拉取请求提问"
      placeholder={
        placeholder ??
        (continuing ? "和 AGY 一起工作" : "就此拉取请求提问")
      }
      title="Enter 发送，Shift + Enter 换行"
      value={value}
      readOnly={locked}
      maxLength={16000}
      onChange={(e) => edit(e.target.value)}
      onKeyDown={(e) => {
        if (
          e.key !== "Enter" ||
          e.shiftKey ||
          e.nativeEvent.isComposing ||
          e.keyCode === 229
        )
          return;
        e.preventDefault();
        if (!e.repeat && !locked) submit();
      }}
    />
  );
}
// ChatBox is keyed by PR snapshot. Only follow new text while the reader is
// already at the end. Preserve the first visible turn across minimize / reopen.
function useTranscript(data: ChatState | undefined, visible: boolean) {
  const log = useRef<HTMLDivElement>(null);
  const position = useRef<{
    top: number;
    first: string;
    offset: number;
  } | null>(null);
  const [earlier, setEarlier] = useState(false);
  function latest() {
    position.current = null;
    setEarlier(false);
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }
  function remember() {
    const el = log.current;
    if (!el || !el.clientHeight) return;
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 16) {
      position.current = null;
      setEarlier(false);
      return;
    }
    const top = el.getBoundingClientRect().top;
    const first = Array.from(el.children).find(
      (item) => item.getBoundingClientRect().bottom > top,
    );
    position.current = {
      top: el.scrollTop,
      first: first?.querySelector(".question")?.textContent || "",
      offset: first ? first.getBoundingClientRect().top - top : 0,
    };
    setEarlier(true);
  }
  const route = data?.route;
  useLayoutEffect(latest, [route?.engine, route?.project, route?.folder]);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    const place = () => {
      const saved = position.current;
      if (!saved) {
        el.scrollTop = el.scrollHeight;
        return;
      }
      // The bounded history may evict its oldest turn upon completion.
      const matches = Array.from(el.children).filter(
        (row) => row.querySelector(".question")?.textContent === saved.first,
      );
      el.scrollTop =
        matches.length === 1
          ? el.scrollTop +
            matches[0].getBoundingClientRect().top -
            el.getBoundingClientRect().top -
            saved.offset
          : saved.top;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [data, visible]);
  return { log, earlier, latest, remember };
}

export function ChatBox({
  session,
  mode = "pr",
  repo,
  repos,
  info,
  value,
  edit,
  copy,
  sent,
  leading,
  question,
  review,
  consumed,
  onFindings,
  onJumpLocation,
  onAttachCurrentFile,
  onAttachFailedChecks,
  currentFileLabel,
  hasFailedChecks = false,
}: {
  session: string;
  mode?: "pr" | "local";
  repo: string;
  repos: Repo[];
  info?: Extra;
  value: string;
  edit: (s: string) => void;
  copy: (review: boolean) => void;
  sent: () => void;
  leading?: ReactNode;
  question: string;
  review?: { session: string; text: string };
  consumed: () => void;
  onFindings?: (findings: ReviewFinding[]) => void;
  onJumpLocation?: (path: string, line: number) => void;
  onAttachCurrentFile?: () => void;
  onAttachFailedChecks?: () => void;
  currentFileLabel?: string;
  hasFailedChecks?: boolean;
}) {
  const prefix = mode === "local" ? "local_chat_" : "chat_";
  const [data, set] = useState<ChatState>(),
    [error, fail] = useState(""),
    [opened, open] = useState(false),
    [fold, setFold] = useState<"bar" | "bubble" | null>(null),
    [form, configure] = useState<Route>(),
    [attachMenu, setAttachMenu] = useState(false),
    [busy, wait] = useState(false);
  const [pending, confirm] = useState<{ review: boolean; question: string }>(),
    [agreed, agree] = useState("");
  const alive = useRef(true),
    seq = useRef(0),
    extractedRef = useRef("");
  const route = data?.route,
    running = data?.turns.at(-1)?.running;
  const hasTurns = !!data?.turns.length;
  const presentation =
    fold === "bubble"
      ? "bubble"
      : hasTurns || pending
        ? (fold ?? (opened ? "expanded" : "bar"))
        : "idle";
  const visible = presentation === "expanded";
  const dock = useRef<HTMLDivElement>(null);

  // Sync structured review-findings from completed AI answers into the view.
  useEffect(() => {
    if (!onFindings || !data?.turns.length) return;
    const allFindings: ReviewFinding[] = [];
    for (const t of data.turns) {
      if (!t.answer || t.running) continue;
      const parsed = parseReviewFindings(t.answer);
      allFindings.push(...parsed.findings);
    }
    const sig = JSON.stringify(allFindings);
    if (sig !== extractedRef.current) {
      extractedRef.current = sig;
      if (allFindings.length) onFindings(allFindings);
    }
  }, [data?.turns]);

  const minimize = () => compact("bubble");
  const geometry = useChatDock(
    dock,
    presentation === "bubble",
    visible && (hasTurns || !!pending),
  );
  // The dock overlays the review. Give only the end of each scroller enough
  // room to bring its last row above the composer, without resizing the page.
  useLayoutEffect(() => {
    const el = dock.current;
    const main = el?.closest("main");
    if (!el || !main) return;
    const measure = () => {
      if (el.dataset.free === "true" || presentation === "bubble") {
        main.style.setProperty(
          "--rw-chat-inset",
          mode === "local" ? "64px" : "24px",
        );
        return;
      }
      const bottomGap = mode === "local" ? 58 : 12;
      const inset = Math.ceil(
        el.getBoundingClientRect().height + bottomGap + 8,
      );
      main.style.setProperty("--rw-chat-inset", inset + "px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      main.style.removeProperty("--rw-chat-inset");
    };
  }, [presentation, mode, geometry.hasCustomPos]);
  const { log, earlier, latest, remember } = useTranscript(data, visible);
  const active = route?.engine === "cli" ? data?.cli : data?.desktop;
  function problem(e: unknown) {
    fail(e instanceof Error ? e.message : "无法连接会话");
    if (!fold) open(true);
  }
  async function load() {
    const id = ++seq.current;
    try {
      const next = await call<ChatState>(prefix + "state", { key, session });
      if (alive.current && seq.current === id) {
        set(next);
        fail("");
      }
    } catch (e) {
      if (alive.current && seq.current === id) problem(e);
    }
  }
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      seq.current++;
    };
  }, []);
  useEffect(() => {
    if (!running || error) return;
    const timer = setTimeout(load, route?.engine === "desktop" ? 2500 : 650);
    return () => clearTimeout(timer);
  }, [data, error]);
  useEffect(() => {
    if (!review || review.session !== session) return;
    consumed();
    configure(undefined);
    setFold(null);
    open(true);
    confirm({ review: true, question: review.text });
  }, [review]);
  function restoreFromBubble() {
    setFold(null);
    configure(undefined);
    open(hasTurns || !!pending);
    focusComposer();
  }
  async function choose(r: Route) {
    wait(true);
    fail("");
    seq.current++;
    try {
      const next = await call<ChatState>(prefix + "route", {
        session,
        key,
        route: { ...r, folder: address(r.folder), project: r.project.trim() },
      });
      if (!alive.current) return;
      set(next);
      configure(undefined);
      agree("");
      open(!!pending || !!next.turns.length);
      focusComposer();
    } catch (e) {
      problem(e);
    } finally {
      wait(false);
    }
  }
  async function send(q: { review: boolean; question: string }) {
    if (!route || busy || running) return;
    wait(true);
    fail("");
    seq.current++;
    try {
      const next = await call<ChatState>(prefix + "start", {
        key,
        session,
        route,
        ...request(q.question, q.review, info),
      });
      if (!alive.current) return;
      agree(JSON.stringify(route));
      set(next);
      confirm(undefined);
      if (!q.review) sent();
      if (dock.current?.contains(document.activeElement)) focusComposer();
    } catch (e) {
      problem(e);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (pending && !pending.review && pending.question !== question)
      confirm(undefined);
  }, [pending, question]);
  function ask() {
    if (!question.trim() || running || busy || !route || pending) return;
    if (question.length > 16000)
      return problem("提问和批注合计超过 16000 字，请精简或移除附加内容。");
    configure(undefined);
    setAttachMenu(false);
    setFold(null);
    open(true);
    const q = { question, review: false };
    if (active && agreed === JSON.stringify(route)) void send(q);
    else confirm(q);
  }
  function settings() {
    setAttachMenu(false);
    if (form) {
      configure(undefined);
      return;
    }
    if (route) configure(route);
    else void load();
  }
  useEffect(() => {
    if (!form) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !target.closest(".dock-settings, .pr-chat .destination")
      )
        configure(undefined);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [form]);
  useEffect(() => {
    if (!attachMenu) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !target.closest(".rw-attach-menu, .rw-attach-btn")
      )
        setAttachMenu(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [attachMenu]);
  const folders = [
    ...new Set([...(data?.projects || []), ...repos.map((r) => r.dir)]),
  ];
  const title = route ? name(route) : "会话";
  const blank = route && !route.project && !route.folder;
  const topic =
    data?.turns[0]?.question.replace(/\s+/g, " ").trim() ||
    (pending?.review
      ? mode === "local"
        ? "审查本地变更"
        : "审查 PR"
      : pending?.question ||
        (mode === "local" ? "就此本地变更提问" : "就此拉取请求提问"));
  function focusComposer() {
    requestAnimationFrame(() =>
      dock.current
        ?.querySelector<HTMLElement>("#pr-question")
        ?.focus({ preventScroll: true }),
    );
  }
  function showChat(focus = false) {
    setFold(null);
    configure(undefined);
    open(true);
    if (focus) focusComposer();
  }
  function compact(next: "bar" | "bubble") {
    if (form) configure(undefined);
    // A presentation change never cancels a turn or dismisses a pending send.
    setFold(next);
    const selector = next === "bar" ? ".chat-title" : ".dock-bubble";
    requestAnimationFrame(() =>
      dock.current
        ?.querySelector<HTMLElement>(selector)
        ?.focus({ preventScroll: true }),
    );
  }
  useEffect(() => {
    const reveal = () => {
      setFold(null);
      configure(undefined);
      // A CI suggestion is an unsent draft, not a new conversation.
      open(hasTurns || !!pending);
    };
    const el = dock.current;
    el?.addEventListener("rw:reveal-chat", reveal);
    return () => el?.removeEventListener("rw:reveal-chat", reveal);
  }, [hasTurns, pending]);

  const hasAttachOptions = !!(onAttachCurrentFile || (hasFailedChecks && onAttachFailedChecks));

  return (
    <div
      ref={dock}
      className="pr-chat"
      data-presentation={presentation}
      {...geometry.props}
      onFocusCapture={(e) => {
        if (presentation === "bar" && e.target.id === "pr-question") showChat();
      }}
      onKeyDown={(e) => {
        if (
          e.key !== "Escape" ||
          e.nativeEvent.isComposing ||
          e.defaultPrevented
        )
          return;
        if (!form) {
          if (visible && !pending && !e.repeat) {
            e.preventDefault();
            e.stopPropagation();
            compact("bar");
          }
          return;
        }
        e.stopPropagation();
        configure(undefined);
        dock.current?.querySelector<HTMLElement>(".destination")?.focus();
      }}
    >
      {presentation === "bubble" ? (
        <button
          type="button"
          className="dock-bubble"
          title={
            (mode === "local" ? "打开本地对话" : "打开 PR 对话") +
            "（可拖动）"
          }
          aria-label={mode === "local" ? "打开本地对话" : "打开 PR 对话"}
          onClick={restoreFromBubble}
        >
          <MessageCircle />
          {(running || pending || error) && (
            <span
              className="chat-running"
              aria-label={running ? "正在回答" : "有待处理的消息"}
            />
          )}
        </button>
      ) : (
        <>
          {geometry.controls}
          {(visible || presentation === "bar") && (
            <div className="row chat-heading">
              <button
                type="button"
                title="缩成气泡"
                aria-label="缩成气泡"
                onClick={minimize}
              >
                <Minus />
              </button>
              <button
                type="button"
                className="chat-title grow"
                title={
                  (visible ? "收起对话" : "查看对话记录") +
                  "（拖动移动 · 双击重置位置）"
                }
                aria-label={visible ? "收起对话" : "查看对话记录"}
                aria-expanded={visible}
                onDoubleClick={geometry.resetPosition}
                onClick={() => (visible ? compact("bar") : showChat(true))}
              >
                <span className="cut">{topic}</span>
              </button>
              {running && <span className="dock-status">正在回答</span>}
              <DockOptions
                minimize={minimize}
                hasCustomPos={geometry.hasCustomPos}
                resetPosition={geometry.resetPosition}
              />
            </div>
          )}
          {error && !form && (
            <div className="row wrap red chat-error">
              {error}
              <button onClick={load}>重新连接</button>
            </div>
          )}
          {visible && (
            <div className="chat-panel">
              <>
                {hasTurns && data && (
                  <div
                    className="turns scroll"
                    ref={log}
                    role="region"
                    tabIndex={0}
                    aria-label={
                      route?.engine === "desktop"
                        ? "本 PR 桌面发送记录"
                        : "本 PR 对话记录"
                    }
                    onScroll={remember}
                  >
                    {data.turns.map((t, i) => {
                      const displayAnswer = t.answer
                        ? parseReviewFindings(t.answer).cleanMarkdown ||
                          t.answer
                        : "";
                      return (
                        <div key={i}>
                          <div className="question">{t.question}</div>
                          {displayAnswer &&
                            (route?.engine === "desktop" ? (
                              <div className="desktop-receipt">
                                {displayAnswer}
                              </div>
                            ) : (
                              <div className="prose">
                                {renderMarkdown(displayAnswer, onJumpLocation)}
                              </div>
                            ))}
                          {t.running && (
                            <small>
                              {route?.engine === "desktop"
                                ? "正在同步 AGY 桌面状态…"
                                : t.answer
                                  ? "处理中…"
                                  : mode === "local"
                                    ? "正在分析本地变更…"
                                    : "正在分析 PR…"}
                            </small>
                          )}
                          {t.error && (
                            <div className="row wrap red">
                              <span>{t.error}</span>
                              {!value &&
                                route?.engine === "cli" &&
                                !t.question.startsWith("审查") && (
                                  <button onClick={() => edit(t.question)}>
                                    填回问题
                                  </button>
                                )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {earlier && hasTurns && !pending && (
                  <button
                    className="dock-latest"
                    title="回到最新消息"
                    aria-label="回到最新消息"
                    onClick={latest}
                  >
                    <ArrowDown />
                  </button>
                )}
                {pending && route && (
                  <div className="pledge scroll">
                    {active ? (
                      <>
                        <p>
                          {pending.review ? "审查" : "提问"}将附带当前
                          {mode === "local"
                            ? "本地变更差异"
                            : " PR 说明、检查和代码差异"}
                          ，使用 AGY 额度。
                          {route.engine === "desktop"
                            ? "在桌面新建会话，回答在 AGY 查看。"
                            : "以计划模式和严格工具权限运行。"}
                          {blank
                            ? "插件仅临时保留，AGY 可能保留历史。"
                            : "记录保存在插件数据目录。"}{" "}
                        </p>
                        {(route.folder || route.project) && (
                          <p className="cut" title={route.folder}>
                            {[route.project, route.folder]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        )}
                      </>
                    ) : route.engine === "desktop" ? (
                      <p>
                        宿主未提供桌面会话接口。可在「选择项目」中改用页内对话。
                      </p>
                    ) : (
                      <Missing reload={load} />
                    )}
                    <div className="row wrap">
                      <button onClick={settings}>选择项目</button>
                      <span className="grow" />
                      <button
                        onClick={() => {
                          confirm(undefined);
                          open(hasTurns);
                          focusComposer();
                        }}
                      >
                        取消
                      </button>
                      {active ? (
                        <button
                          disabled={
                            busy ||
                            running ||
                            (!pending.review && pending.question !== question)
                          }
                          className="primary"
                          onClick={() => send(pending)}
                        >
                          确认{pending.review ? "审查" : "发送"}
                        </button>
                      ) : (
                        <button
                          className="primary"
                          onClick={() => copy(pending.review)}
                        >
                          复制{pending.review ? "审查指令" : "问题"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            </div>
          )}
          <div className="ask row">
            {presentation === "idle" && (
              <DockOptions
                minimize={minimize}
                hasCustomPos={geometry.hasCustomPos}
                resetPosition={geometry.resetPosition}
              />
            )}
            {form && (
              <div
                className="chat-panel dock-settings"
                role="dialog"
                aria-label="对话设置"
              >
                <div className="chat-form scroll">
                  <div className="row route-row">
                    <Laptop />
                    {data?.desktop || form.engine === "desktop" ? (
                      <select
                        aria-label="会话方式"
                        className="grow"
                        value={form.engine}
                        onChange={(e) =>
                          configure({
                            engine:
                              e.target.value === "desktop" ? "desktop" : "cli",
                            folder: "",
                            project: "",
                          })
                        }
                      >
                        <option value="cli">此计算机 · AGY CLI</option>
                        <option value="desktop" disabled={!data?.desktop}>
                          AGY 桌面新会话
                        </option>
                      </select>
                    ) : (
                      <span className="grow cut">此计算机 · AGY CLI</span>
                    )}
                    <button
                      title="关闭项目选择"
                      aria-label="关闭项目选择"
                      onClick={() => configure(undefined)}
                    >
                      <X />
                    </button>
                  </div>
                  <button
                    disabled={busy}
                    className="choice"
                    onClick={() =>
                      choose({ engine: form.engine, folder: "", project: "" })
                    }
                  >
                    <MessageSquare />
                    <span className="grow">临时聊天</span>
                    {blank && route.engine === form.engine && <Check />}
                  </button>
                  {form.engine === "cli" &&
                    folders.map((f) => (
                      <button
                        disabled={busy}
                        key={f}
                        title={f}
                        className="choice"
                        onClick={() =>
                          choose({ engine: "cli", folder: f, project: "" })
                        }
                      >
                        <Folder />
                        <span className="grow cut">{f}</span>
                        {route?.folder === f && !route.project && <Check />}
                      </button>
                    ))}
                  <details className="custom-route">
                    <summary title={repo}>
                      <Folder />
                      <span className="grow cut">
                        {form.project || "选择项目"}
                      </span>
                      <ChevronRight />
                    </summary>
                    {form.engine === "cli" && (
                      <input
                        aria-label="本地项目目录"
                        placeholder="粘贴本地项目文件夹路径"
                        value={form.folder}
                        onChange={(e) =>
                          configure({ ...form, folder: e.target.value })
                        }
                      />
                    )}
                    <input
                      aria-label="AGY 项目标识"
                      maxLength={128}
                      placeholder={
                        form.engine === "cli"
                          ? "AGY CLI 项目名或 ID（可选）"
                          : "AGY 桌面项目 ID"
                      }
                      value={form.project}
                      onChange={(e) =>
                        configure({ ...form, project: e.target.value })
                      }
                    />
                    <div className="row">
                      <span className="caption grow">
                        {form.engine === "cli"
                          ? "按仓库记住选择。切换项目会分开聊天记录。"
                          : "每次发送新建一个会话，回复在 AGY 中查看。"}
                      </span>
                      <button
                        className="primary"
                        onClick={() => choose(form)}
                        disabled={busy || !(form.folder || form.project).trim()}
                      >
                        使用项目
                      </button>
                    </div>
                  </details>
                  {!data?.cli && form.engine === "cli" && (
                    <Missing reload={load} />
                  )}
                  {error && <div className="red">{error}</div>}
                </div>
              </div>
            )}
            {attachMenu && hasAttachOptions && (
              <div
                className="popup rw-attach-menu"
                role="menu"
                aria-label="附加到提问"
                style={{ position: "absolute", left: 10, bottom: "calc(100% + 6px)" }}
              >
                {onAttachCurrentFile && currentFileLabel && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachMenu(false);
                      onAttachCurrentFile();
                    }}
                  >
                    引用当前文件：{currentFileLabel.split("/").at(-1)}
                  </button>
                )}
                {hasFailedChecks && onAttachFailedChecks && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachMenu(false);
                      onAttachFailedChecks();
                    }}
                  >
                    分析失败的 CI 检查
                  </button>
                )}
              </div>
            )}
            {hasAttachOptions && (
              <button
                type="button"
                className="rw-attach-btn"
                title="附加文件或上下文"
                aria-label="附加文件或上下文"
                aria-expanded={attachMenu}
                onClick={() => setAttachMenu(!attachMenu)}
                style={{ padding: 6, color: "var(--dim)" }}
              >
                <Plus size={15} />
              </button>
            )}
            {leading}
            <QuestionInput
              value={value}
              edit={edit}
              locked={busy || (!!pending && !pending.review)}
              continuing={hasTurns}
              placeholder={
                mode === "local"
                  ? "就此本地变更提问或要求分析…"
                  : undefined
              }
              submit={ask}
            />
            <button
              className="destination"
              title={"选择会话项目 · " + (route?.folder || title)}
              aria-label="选择会话项目"
              aria-expanded={!!form}
              aria-haspopup="dialog"
              disabled={busy || !!running}
              onClick={settings}
            >
              <SlidersHorizontal />
            </button>
            {presentation === "idle" && (
              <button
                type="button"
                className="rw-idle-min"
                title="缩成气泡"
                aria-label="缩成气泡"
                onClick={minimize}
              >
                <Minus />
              </button>
            )}
            {question.trim() && !pending && (error || (data && !active)) && (
              <button title="复制问题到项目会话" onClick={() => copy(false)}>
                <Copy />
              </button>
            )}
            {running && route?.engine === "cli" ? (
              <button
                className="ask-go"
                title="停止回答"
                onClick={() =>
                  call(prefix + "stop", { key, session, route })
                    .then(load)
                    .catch(problem)
                }
              >
                <Square />
              </button>
            ) : (
              <button
                title="发送问题"
                className="ask-go"
                disabled={
                  !route || !question.trim() || busy || !!running || !!pending
                }
                onClick={ask}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
function Missing({ reload }: { reload: () => void }) {
  return (
    <div className="row wrap caption">
      未找到 AGY CLI。安装后在终端运行 agy
      登录，或在已有对话右侧「+」打开代码审查。
      {!!app.getHostCapabilities()?.openLinks && (
        <button
          onClick={() =>
            app.openLink({
              url: "https://antigravity.google/docs/getting-started/?tab=cli",
            })
          }
        >
          安装说明
        </button>
      )}
      <button onClick={reload}>重新检测</button>
    </div>
  );
}
