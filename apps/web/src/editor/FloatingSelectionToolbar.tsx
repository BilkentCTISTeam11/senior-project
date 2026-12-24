import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { GripVertical } from 'lucide-react';
import { useEditorStore } from './editor.store';

/** Review MJ5: Tailwind's `md` breakpoint (the kitchen sheet is a bottom panel below it, a side panel from it up). */
const isPhone = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !window.matchMedia('(min-width: 768px)').matches;

/**
 * `label` names the toolbar for assistive technology (S11: `role="toolbar"`); `hint` is its tooltip and description
 * (e.g. a keyboard alternative).
 * `liftAboveKitchenSheet` (the run member's toolbar): on a phone the non-modal kitchen sheet is a bottom panel over the
 * 3D view, so the toolbar's default place, and any place the user dragged it to, stays above the panel's measured height.
 */
export function FloatingSelectionToolbar({ children, label, hint, liftAboveKitchenSheet = false }: { children: ReactNode; label: string; hint?: string; liftAboveKitchenSheet?: boolean }) {
  const { t } = useTranslation();
  const storedPosition = useEditorStore((s) => s.toolbarPosition);
  const setToolbarPosition = useEditorStore((s) => s.setToolbarPosition);
  const sheetHeight = useEditorStore((s) => s.kitchenSheetHeight);
  // 60.4: over a small phone sheet (catalogue after an add) the docked toolbar rides up with the bottom row
  // (`--editor-sheet-h`, 0 on md+), so it never covers the camera/undo buttons. A dragged position is kept as is.
  const sheetLifted = useEditorStore((s) => s.sheet !== null && s.sheetSnap === 'small');
  const viewport = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [toolbarSize, setToolbarSize] = useState({ width: 200, height: 42 });
  const dragStart = useRef<{ x: number; y: number; toolbarX: number; toolbarY: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const viewportElement = viewport.current;
    const toolbarElement = toolbar.current;
    if (!viewportElement || !toolbarElement) return;
    const observer = new ResizeObserver(() => {
      setViewportSize({ width: viewportElement.clientWidth, height: viewportElement.clientHeight });
      setToolbarSize({ width: toolbarElement.offsetWidth, height: toolbarElement.offsetHeight });
    });
    observer.observe(viewportElement);
    observer.observe(toolbarElement);
    return () => observer.disconnect();
  }, []);

  // CV3-05a6: from md up an open sheet is a side panel on the right (Sheet.tsx: right 108 px + 420 px wide); the toolbar
  // stays left of it so its last button (the X) is never under the panel.
  const sideSheetOpen = useEditorStore((s) => s.sheet !== null);
  const rightInset = sideSheetOpen && !isPhone() ? SIDE_SHEET_INSET_PX : 0;
  const area = freeArea(viewportSize, toolbarSize, rightInset);
  const position = placeToolbar(storedPosition, viewportSize, toolbarSize, liftAboveKitchenSheet && sheetHeight > 0 && isPhone() ? sheetHeight + 12 : 0, rightInset);

  const stopCanvasEvent = (event: React.PointerEvent<HTMLDivElement>) => event.stopPropagation();
  return (
    <div ref={viewport} className="pointer-events-none absolute inset-0 z-[5]">
      <div
        ref={toolbar}
        role="toolbar"
        aria-label={label}
        title={hint}
        aria-description={hint}
        className="pointer-events-auto absolute flex w-max -translate-x-1/2 -translate-y-1/2 items-stretch gap-1 rounded-lg border border-ink-200 bg-white/95 p-1 shadow-md backdrop-blur"
        style={{
          left: position.x,
          top: !storedPosition && sheetLifted ? `calc(${position.y}px - var(--editor-sheet-h, 0px))` : position.y,
          maxWidth: Math.max(0, viewportSize.width - 16),
        }}
        onPointerDown={stopCanvasEvent}
        onPointerMove={stopCanvasEvent}
        onPointerUp={stopCanvasEvent}
        onPointerCancel={stopCanvasEvent}
      >
        <button
          type="button"
          aria-label={t('editor.dragToolbar')}
          title={t('editor.dragToolbar')}
          // Not styled as a button (Figma/TradingView toolbar): no rounded hover fill, just the grab
          // cursor and a subtle colour shift; the touch target stays 44×44 (size-11), the visible glyph
          // is smaller. The right border doubles as the separator from the first real button.
          // GENEL-09: a column of its own, as high as the bar: when the buttons wrap (a door on a phone), it stays at the edge, in the middle.
          className="flex min-h-11 w-11 shrink-0 touch-none cursor-grab items-center justify-center border-r border-ink-200 text-ink-500 hover:text-ink-700 active:cursor-grabbing"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            dragStart.current = {
              x: event.clientX,
              y: event.clientY,
              toolbarX: position.x,
              toolbarY: position.y,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            event.stopPropagation();
            if (!dragStart.current) return;
            setToolbarPosition(
              clampToolbarPosition(
                {
                  x: dragStart.current.toolbarX + event.clientX - dragStart.current.x,
                  y: dragStart.current.toolbarY + event.clientY - dragStart.current.y,
                },
                area,
                toolbarSize,
              ),
            );
          }}
          onPointerUp={(event) => {
            event.stopPropagation();
            dragStart.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={(event) => {
            event.stopPropagation();
            dragStart.current = null;
          }}
        >
          <GripVertical className="size-3.5" />
        </button>
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">{children}</div>
      </div>
    </div>
  );
}

/**
 * Where the toolbar sits: its stored place, else bottom centre above the bottom row (104 px). `covered` (px, 0 for none) is
 * the height of a panel over the bottom of the view (review MJ5: the phone's kitchen sheet): the toolbar, wherever it was
 * put, stays above it.
 */
export function placeToolbar(
  stored: { x: number; y: number } | null,
  viewport: { width: number; height: number },
  toolbar: { width: number; height: number },
  covered = 0,
  rightInset = 0,
) {
  const area = freeArea(viewport, toolbar, rightInset);
  const clamped = clampToolbarPosition(
    stored ?? { x: area.width / 2, y: viewport.height - toolbar.height / 2 - Math.max(104, covered) },
    area,
    toolbar,
  );
  return covered ? { x: clamped.x, y: Math.min(clamped.y, viewport.height - covered - toolbar.height / 2) } : clamped;
}

/** The side sheet's footprint from the view's right edge on md+ (Sheet.tsx `md:right-[108px] md:w-[420px]`). */
export const SIDE_SHEET_INSET_PX = 108 + 420;

/** The part of the view left of a side panel; never narrower than the toolbar plus its margins (a narrow md view). */
function freeArea(viewport: { width: number; height: number }, toolbar: { width: number; height: number }, rightInset: number) {
  if (rightInset <= 0) return viewport;
  return { width: Math.min(viewport.width, Math.max(toolbar.width + 16, viewport.width - rightInset)), height: viewport.height };
}

function clampToolbarPosition(
  position: { x: number; y: number },
  viewport: { width: number; height: number },
  toolbar: { width: number; height: number },
) {
  const margin = 8;
  const xLimit = viewport.width / 2 - toolbar.width / 2 - margin;
  const yLimit = viewport.height / 2 - toolbar.height / 2 - margin;
  return {
    x:
      viewport.width / 2 +
      Math.max(
        -Math.max(0, xLimit),
        Math.min(Math.max(0, xLimit), position.x - viewport.width / 2),
      ),
    y:
      viewport.height / 2 +
      Math.max(
        -Math.max(0, yLimit),
        Math.min(Math.max(0, yLimit), position.y - viewport.height / 2),
      ),
  };
}
