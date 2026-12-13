import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import { sections, type Preferences, type Section } from "./types";

export function Menu({
  label,
  trigger,
  children,
  styleName = "",
  disabled = false,
  wide = false,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  styleName?: string;
  disabled?: boolean;
  wide?: boolean;
}) {
  const [shown, set] = useState(false);
  const btn = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null);
  function close() {
    set(false);
    btn.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!shown) return;
    function place() {
      const r = btn.current!.getBoundingClientRect(),
        el = box.current!;
      el.style.left =
        Math.max(
          8,
          Math.min(innerWidth - el.offsetWidth - 8, r.right - el.offsetWidth),
        ) + "px";
      el.style.top = r.bottom + 5 + "px";
      el.style.maxHeight = Math.max(64, innerHeight - r.bottom - 13) + "px";
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    function outside(e: Event) {
      const n = e.target as Node;
      if (!btn.current?.contains(n) && !box.current?.contains(n)) set(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key);
    };
  }, [shown]);
  return (
    <>
      <button
        ref={btn}
        className={styleName}
        title={label}
        aria-label={label}
        disabled={disabled}
        aria-expanded={shown}
        onClick={() => set(!shown)}
      >
        {trigger}
      </button>
      {shown && (
        <div
          ref={box}
          className={"popup scroll" + (wide ? " wide" : "")}
          role="group"
          aria-label={label}
        >
          {children(close)}
        </div>
      )}
    </>
  );
}

export function DisplayMenu({
  prefs,
  patch,
  refresh,
}: {
  prefs: Preferences;
  patch: (p: Partial<Preferences>) => void;
  refresh: () => void;
}) {
  return (
    <Menu label="视图设置" trigger={<SlidersHorizontal />}>
      {(close) => (
        <>
          <small>视图</small>
          {[true, false].map((compact) => (
            <button
              key={String(compact)}
              aria-pressed={compact === prefs.compact}
              onClick={() => patch({ compact })}
            >
              {compact ? "紧凑" : "详细"}
              {compact === prefs.compact && <Check />}
            </button>
          ))}
          <hr />
          <small>板块</small>
          {(Object.keys(sections) as Section[])
            .filter((k) => k !== "saved")
            .map((k) => {
              const enabled = prefs.visible.includes(k);
              return (
                <button
                  key={k}
                  aria-pressed={enabled}
                  title={
                    k === "recent"
                      ? "最近打开的 PR"
                      : k === "merged"
                        ? "我创建且已合并的 PR"
                        : undefined
                  }
                  onClick={() =>
                    patch({
                      visible: enabled
                        ? prefs.visible.filter((x) => x !== k)
                        : [...prefs.visible, k],
                    })
                  }
                >
                  {sections[k]}
                  {enabled && <Check />}
                </button>
              );
            })}
          <hr />
          <button
            onClick={() => {
              close();
              refresh();
            }}
          >
            刷新当前视图
          </button>
        </>
      )}
    </Menu>
  );
}
