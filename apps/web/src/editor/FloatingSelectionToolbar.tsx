import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { GripVertical } from 'lucide-react';
import { useEditorStore } from './editor.store';

/**
 * Below md the toolbar's round badges (the deselect X, the angle field) float just above it (`ToolbarButton cornerOnPhone`). A toolbar dragged to the top edge has no
 * room above, so they flip below it. The toolbar tells its children which side has room.
 */
const BADGE_ROOM = 56;
const BadgeSideContext = createContext<'above' | 'below'>('above');
export const useBadgeSide = () => useContext(BadgeSideContext);

/** `label` names the toolbar for assistive technology (S11: `role="toolbar"`); `hint` is its tooltip and description (e.g. a keyboard alternative). */
export function FloatingSelectionToolbar({ children, label, hint }: { children: ReactNode; label: string; hint?: string }) {
  const { t } = useTranslation();
  const storedPosition = useEditorStore((s) => s.toolbarPosition);
  const setToolbarPosition = useEditorStore((s) => s.setToolbarPosition);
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

  const position = clampToolbarPosition(
    storedPosition ?? {
      x: viewportSize.width / 2,
      y: viewportSize.height - toolbarSize.height / 2 - 104,
    },
    viewportSize,
    toolbarSize,
  );

  const badgeSide: 'above' | 'below' = position.y - toolbarSize.height / 2 >= BADGE_ROOM ? 'above' : 'below';
  const stopCanvasEvent = (event: React.PointerEvent<HTMLDivElement>) => event.stopPropagation();
  return (
    <div ref={viewport} className="pointer-events-none absolute inset-0 z-[5]">
      <div
        ref={toolbar}
        role="toolbar"
        aria-label={label}
        title={hint}
        aria-description={hint}
        className="pointer-events-auto absolute flex w-max -translate-x-1/2 -translate-y-1/2 flex-wrap items-center justify-center gap-1 rounded-lg border border-ink-200 bg-white/95 p-1 shadow-md backdrop-blur"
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
          className="flex size-11 shrink-0 touch-none cursor-grab items-center justify-center border-r border-ink-200 text-ink-500 hover:text-ink-700 active:cursor-grabbing"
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
                viewportSize,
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
        <BadgeSideContext.Provider value={badgeSide}>{children}</BadgeSideContext.Provider>
      </div>
    </div>
  );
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
