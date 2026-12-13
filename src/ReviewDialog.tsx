import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

const focusable =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';
export function ReviewDialog({
  screen,
  busy,
  close,
  children,
}: {
  screen: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      const node = event.target;
      if (node instanceof HTMLElement && !panel.current?.contains(node))
        opener.current = node;
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useLayoutEffect(() => {
    const root = panel.current;
    if (!screen || !root) return;
    // Keep a real inline input's autofocus; on confirmation put focus on cancel, never the write action.
    const all = () =>
      [...root.querySelectorAll<HTMLElement>(focusable)].filter(
        (el) => el.getClientRects().length && !el.closest("[inert]"),
      );
    const preferred = root.querySelector<HTMLElement>(
      "[data-dialog-safe-focus]:not(:disabled)",
    );
    if (!root.contains(document.activeElement) || screen === "confirm")
      (preferred ?? all()[0] ?? root).focus({ preventScroll: true });
  }, [screen]);
  const visible = !!screen;
  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      const node = opener.current;
      if (node?.isConnected)
        requestAnimationFrame(() => node.focus({ preventScroll: true }));
    };
  }, [visible]);
  if (!screen) return null;
  return (
    <div
      className="veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
    >
      <section
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-dialog-title"
        className="dialog"
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            !e.defaultPrevented &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (!busy) close();
          }
          if (e.key !== "Tab") return;
          const items = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(focusable),
          ].filter(
            (el) => el.getClientRects().length && !el.closest("[inert]"),
          );
          const first = items[0],
            last = items.at(-1);
          if (!first) {
            e.preventDefault();
            e.currentTarget.focus();
            return;
          }
          if (
            document.activeElement === e.currentTarget ||
            (e.shiftKey
              ? document.activeElement === first
              : document.activeElement === last)
          ) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus({ preventScroll: true });
          }
        }}
      >
        {children}
      </section>
    </div>
  );
}
