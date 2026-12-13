import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { GripVertical, Minus, RotateCcw } from "lucide-react";

type Point = { x: number; y: number };
type Gesture = {
  kind: "move" | "width-left" | "width-right" | "height";
  pointer: number;
  x: number;
  y: number;
  startLeft: number;
  startTop: number;
  startWidth: number;
  startHeight: number;
  bounds: DOMRect;
  moved: boolean;
  originalSize: { width: number; height: number };
  originalPos: Point | null;
};

const clamp = (n: number, min: number, max: number) =>
  Math.min(Math.max(min, max), Math.max(min, Math.round(n)));

export function useChatDock(
  dock: RefObject<HTMLDivElement | null>,
  bubble: boolean,
  expanded: boolean,
) {
  const [panelPos, setPanelPos] = useState<Point | null>(null);
  const [bubblePos, setBubblePos] = useState<Point | null>(null);
  const [size, setSize] = useState({ width: 760, height: 400 });
  const [limits, setLimits] = useState({
    width: Math.max(320, window.innerWidth - 24),
    height: Math.max(260, window.innerHeight - 24),
  });
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);

  const pos = bubble ? bubblePos : panelPos;
  const setPos = bubble ? setBubblePos : setPanelPos;

  useLayoutEffect(() => {
    const el = dock.current;
    const layer = el?.parentElement;
    if (!layer) return;
    const syncBounds = () => {
      const w = layer.clientWidth;
      const h = layer.clientHeight;
      setLimits({
        width: Math.max(260, w),
        height: Math.max(200, h),
      });
      if (!el) return;
      const elW = Math.min(el.offsetWidth || size.width, w);
      const elH = Math.min(el.offsetHeight || size.height, h);
      setPanelPos((prev) =>
        prev
          ? {
              x: clamp(prev.x, 0, Math.max(0, w - elW)),
              y: clamp(prev.y, 0, Math.max(0, h - elH)),
            }
          : null,
      );
      setBubblePos((prev) =>
        prev
          ? {
              x: clamp(prev.x, 0, Math.max(0, w - 44)),
              y: clamp(prev.y, 0, Math.max(0, h - 44)),
            }
          : null,
      );
    };
    syncBounds();
    const observer = new ResizeObserver(syncBounds);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [bubble, expanded]);

  function clear() {
    gesture.current = null;
    const el = dock.current;
    if (!el) return;
    el.style.removeProperty("translate");
    delete el.dataset.moving;
  }

  function cancel() {
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "move") setPos(g.originalPos);
    else {
      setSize(g.originalSize);
      setPanelPos(g.originalPos);
    }
    clear();
  }

  useLayoutEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !gesture.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    return () => {
      clear();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
    };
  }, [bubble, expanded]);

  const min = { width: 320, height: 260 };

  function adjust(kind: "width" | "height", next: number) {
    const minVal = Math.min(min[kind], limits[kind]);
    const value = clamp(next, minVal, limits[kind]);
    setSize((prev) => ({ ...prev, [kind]: value }));
    return value;
  }

  function resetPosition() {
    if (bubble) setBubblePos(null);
    else setPanelPos(null);
  }

  function start(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current || !e.isPrimary) return;
    suppressClick.current = false;
    if (e.button !== 0 || e.ctrlKey || !(e.target instanceof Element)) return;
    const control = e.target.closest<HTMLElement>(
      ".chat-grip, .chat-title, .dock-bubble, .dock-resize, .dock-width",
    );
    const el = dock.current;
    const layer = el?.parentElement;
    if (!control || !el || !layer) return;
    if (window.innerWidth < 460 && !control.classList.contains("dock-bubble") && !control.classList.contains("chat-grip") && !control.classList.contains("chat-title")) {
      return;
    }
    e.preventDefault();
    control.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const bounds = layer.getBoundingClientRect();
    const kind: Gesture["kind"] = control.classList.contains("dock-width")
      ? control.classList.contains("left")
        ? "width-left"
        : "width-right"
      : control.classList.contains("dock-resize")
        ? "height"
        : "move";
    gesture.current = {
      pointer: e.pointerId,
      kind,
      x: e.clientX,
      y: e.clientY,
      startLeft: rect.left - bounds.left,
      startTop: rect.top - bounds.top,
      startWidth: rect.width,
      startHeight: rect.height,
      bounds,
      moved: false,
      originalSize: size,
      originalPos: pos,
    };
  }

  function onMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    const el = dock.current;
    if (!el || !g || g.pointer !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    suppressClick.current = true;
    const { bounds, startLeft, startTop, startWidth, startHeight } = g;

    if (g.kind === "width-left" || g.kind === "width-right") {
      const maxWidth =
        panelPos && g.kind === "width-right"
          ? Math.max(min.width, bounds.width - startLeft)
          : panelPos && g.kind === "width-left"
            ? Math.max(min.width, startLeft + startWidth)
            : bounds.width;
      const target = startWidth + (g.kind === "width-left" ? -dx : dx);
      const nextWidth = clamp(
        target,
        Math.min(min.width, bounds.width),
        maxWidth,
      );
      setSize((prev) => ({ ...prev, width: nextWidth }));
      if (panelPos && g.kind === "width-left") {
        const rightEdge = startLeft + startWidth;
        setPanelPos({
          x: clamp(rightEdge - nextWidth, 0, Math.max(0, bounds.width - nextWidth)),
          y: startTop,
        });
      }
      return;
    }

    if (g.kind === "height") {
      const maxHeight = panelPos
        ? Math.max(min.height, startTop + startHeight)
        : bounds.height;
      const nextHeight = clamp(
        startHeight - dy,
        Math.min(min.height, bounds.height),
        maxHeight,
      );
      setSize((prev) => ({ ...prev, height: nextHeight }));
      if (panelPos) {
        const bottomEdge = startTop + startHeight;
        setPanelPos({
          x: startLeft,
          y: clamp(bottomEdge - nextHeight, 0, Math.max(0, bounds.height - nextHeight)),
        });
      }
      return;
    }

    const maxX = Math.max(0, bounds.width - startWidth);
    const maxY = Math.max(0, bounds.height - startHeight);
    const nextX = clamp(startLeft + dx, 0, maxX);
    const nextY = clamp(startTop + dy, 0, maxY);
    el.dataset.moving = "true";
    el.style.translate = nextX - startLeft + "px " + (nextY - startTop) + "px";
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    if (g.kind === "move" && g.moved) {
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      const maxX = Math.max(0, g.bounds.width - g.startWidth);
      const maxY = Math.max(0, g.bounds.height - g.startHeight);
      setPos({
        x: clamp(g.startLeft + dx, 0, maxX),
        y: clamp(g.startTop + dy, 0, maxY),
      });
    }
    clear();
  }

  function edge(kind: "width-left" | "width-right" | "height") {
    const horizontal = kind !== "height";
    const dim = horizontal ? "width" : "height";
    if (limits[dim] <= min[dim]) return null;
    const label = horizontal ? "调整对话宽度" : "调整对话高度";
    const value = Math.min(size[dim], limits[dim]);
    return (
      <div
        key={kind}
        className={
          kind === "height"
            ? "dock-resize"
            : kind === "width-left"
              ? "dock-width left"
              : "dock-width right"
        }
        role="separator"
        aria-label={label}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuenow={value}
        aria-valuemin={min[dim]}
        aria-valuemax={limits[dim]}
        title={label}
        tabIndex={0}
        onKeyDown={(e) => {
          let delta = 0;
          if (horizontal && (e.key === "ArrowLeft" || e.key === "ArrowRight"))
            delta = (e.key === "ArrowLeft") === (kind === "width-left") ? 12 : -12;
          if (!horizontal && (e.key === "ArrowUp" || e.key === "ArrowDown"))
            delta = e.key === "ArrowUp" ? 12 : -12;
          if (!delta) return;
          e.preventDefault();
          adjust(dim, value + delta);
        }}
      />
    );
  }

  const narrowScreen = typeof window !== "undefined" && window.innerWidth < 460;
  const style = bubble
    ? bubblePos && !narrowScreen
      ? { left: bubblePos.x, top: bubblePos.y }
      : undefined
    : {
        width: narrowScreen ? "100%" : Math.min(size.width, limits.width),
        height: expanded
          ? Math.min(size.height, limits.height)
          : undefined,
        ...(panelPos && !narrowScreen
          ? { left: panelPos.x, top: panelPos.y }
          : {}),
      };

  return {
    hasCustomPos: !!pos,
    resetPosition,
    props: {
      "data-free": pos && !narrowScreen ? "true" : undefined,
      style,
      onPointerDownCapture: start,
      onPointerMove: onMove,
      onPointerUp: finish,
      onLostPointerCapture: cancel,
      onPointerCancel: cancel,
      onClickCapture: (e: MouseEvent<HTMLDivElement>) => {
        if (e.detail > 0 && suppressClick.current) {
          e.preventDefault();
          e.stopPropagation();
          suppressClick.current = false;
        }
      },
    },
    controls: (
      <>
        {expanded && edge("height")}
        {edge("width-left")}
        {edge("width-right")}
      </>
    ),
  };
}

export function DockOptions({
  minimize,
  hasCustomPos,
  resetPosition,
}: {
  minimize: () => void;
  hasCustomPos?: boolean;
  resetPosition?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const grip = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    action.current?.focus({ preventScroll: true });
    const outside = (e: globalThis.PointerEvent) => {
      if (
        e.target instanceof Node &&
        !grip.current?.parentElement?.contains(e.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div
      className="dock-options"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
        grip.current?.focus({ preventScroll: true });
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label="对话选项"
        ref={grip}
        className="chat-grip"
        aria-haspopup="menu"
        aria-expanded={open}
        title="拖动以自由移动 · 双击回默认位置 · 点击打开选项"
        onDoubleClick={resetPosition}
        onContextMenu={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
        onClick={() => setOpen(!open)}
      >
        <GripVertical />
      </button>
      {open && (
        <div role="menu" aria-label="对话选项">
          <button
            ref={action}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              minimize();
            }}
          >
            <Minus />
            最小化输入框
          </button>
          {hasCustomPos && resetPosition && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                resetPosition();
              }}
            >
              <RotateCcw />
              重置默认位置
            </button>
          )}
        </div>
      )}
    </div>
  );
}
