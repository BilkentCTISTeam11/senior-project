import { type ButtonHTMLAttributes, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

/** Figma symbol "Chip": pill toggle used for categories, filters and sort. Active = emerald (Web Screens palette). */
export function Chip({ active, className, children, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        'inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        active
          ? 'border-emerald-500 bg-emerald-500 text-white'
          : 'border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function ChipRow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const drag = useRef<{
    pointerId: number;
    x: number;
    scrollLeft: number;
    started: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const previousActive = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const update = () =>
      setEdges({
        left: element.scrollLeft > 2,
        right: element.scrollLeft + element.clientWidth < element.scrollWidth - 2,
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    Array.from(element.children).forEach((child) => observer.observe(child));
    element.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [children]);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaX !== 0 || event.deltaY === 0 || element.scrollWidth <= element.clientWidth)
        return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);
  useLayoutEffect(() => {
    const element = row.current;
    const active = element?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? null;
    if (previousActive.current === active) return;
    previousActive.current = active;
    if (!element || !active) return;
    const rowBox = element.getBoundingClientRect();
    const activeBox = active.getBoundingClientRect();
    if (activeBox.left < rowBox.left + 12) element.scrollLeft += activeBox.left - rowBox.left - 12;
    else if (activeBox.right > rowBox.right - 12)
      element.scrollLeft += activeBox.right - rowBox.right + 12;
  }, [children]);
  const maskImage = `linear-gradient(to right, ${edges.left ? 'transparent, black 16px' : 'black 0px'}, black calc(100% - 16px), ${edges.right ? 'transparent' : 'black'})`;
  return (
    <div
      ref={row}
      className={cn(
        '-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]',
        (edges.left || edges.right) && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        dragging && 'select-none',
        className,
      )}
      style={{ maskImage }}
      onPointerDownCapture={(event) => {
        const element = row.current;
        if (
          event.pointerType !== 'mouse' ||
          event.button !== 0 ||
          !element ||
          element.scrollWidth <= element.clientWidth
        )
          return;
        drag.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          scrollLeft: element.scrollLeft,
          started: false,
        };
      }}
      onMouseDownCapture={(event) => {
        if (event.button === 0 && drag.current) event.preventDefault();
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        const element = row.current;
        if (!state || !element || event.pointerId !== state.pointerId) return;
        const dx = event.clientX - state.x;
        if (!state.started && Math.abs(dx) <= 5) return;
        if (!state.started) {
          state.started = true;
          window.getSelection()?.removeAllRanges();
          element.setPointerCapture(event.pointerId);
          setDragging(true);
        }
        element.scrollLeft = state.scrollLeft - dx;
        event.preventDefault();
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        if (!state || event.pointerId !== state.pointerId) return;
        if (state.started) {
          suppressClick.current = true;
          row.current?.releasePointerCapture(event.pointerId);
          window.setTimeout(() => {
            suppressClick.current = false;
          }, 0);
        }
        drag.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
      }}
      onClickCapture={(event) => {
        if (!suppressClick.current) return;
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }}
      onDragStartCapture={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}
