import { X } from 'lucide-react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefCallback,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { FLOAT_SHADOW } from '../chrome/Fab';
import { useEditorStore } from '../editor.store';
import { releaseVelocity, resolveSnap, type SheetSnap, SMALL_SHEET_PX, snapHeights } from './sheetSnap';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional strip rendered under the title (e.g. the room panel's tabs). */
  tabs?: ReactNode;
  /** Callback ref to the scrolling content box (60-D keeps the catalogue's scroll position through it). */
  scrollRef?: RefCallback<HTMLDivElement>;
  /** Id of the dialog element (task 59: the status button's `aria-controls`). */
  id?: string;
  /** Task 59: focus moves to the title heading instead of the dialog box when the panel opens. */
  focusTitle?: boolean;
  /** Share of the editor the phone's half stop covers (default one half; the scan review sheet leaves more of the room visible). */
  halfRatio?: number;
  /** Share of the editor the phone's full stop covers (default: all but the top gap; the scan review sheet stops at 70 % so the room stays visible). */
  fullRatio?: number;
}

/** A move shorter than this on the handle is a tap, not a drag. */
const DRAG_THRESHOLD_PX = 6;
/** Until the header is measured, small is the nominal height (handle + title row + room for the safe area). */
const FALLBACK_HEADER_PX = SMALL_SHEET_PX - 20;

/** Fields that raise the soft keyboard: focusing one on a phone takes the sheet to full (B1). */
function isTextEntry(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  return ['text', 'search', 'number', 'email', 'tel', 'url', 'password'].includes(element.type);
}

/** The editor root (`fixed inset-0`, the box the 3D canvas measures): the sheet's heights are fractions of it (B1). */
function editorRootOf(element: HTMLElement | null): HTMLElement | null {
  return element?.closest<HTMLElement>('[data-testid="editor"]') ?? null;
}

const layoutHeightOf = (root: HTMLElement | null) =>
  root?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);

/**
 * Editor panel. From md up it floats to the left of the tool rail (Figma "CatalogPanel" /
 * "CostSummaryPanel": 420 px, 20 px radius) and does not block the viewport. On phones (60-A) it is a
 * non-modal bottom sheet with three heights (small / half / full, `sheetSnap` in the store): the handle
 * and title row drag it, the handle is also a keyboard slider, and the canvas around it stays live.
 */
export function Sheet({ title, onClose, children, tabs, scrollRef, id, focusTitle = false, halfRatio, fullRatio }: Props) {
  const { t } = useTranslation();
  const phone = !useMediaQuery('(min-width: 768px)');
  const snap = useEditorStore((s) => s.sheetSnap);
  const setSheetSnap = useEditorStore((s) => s.setSheetSnap);
  const dialog = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const chrome = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const contentInner = useRef<HTMLDivElement>(null);
  const dragSurface = useRef<HTMLDivElement>(null);
  const safeProbe = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [vh, setVh] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 0));
  const [natural, setNatural] = useState(0);
  // Small ends at the bottom of the title row (no tabs or content peek), plus the bottom safe area.
  const [headerPx, setHeaderPx] = useState(FALLBACK_HEADER_PX);
  const [safePx, setSafePx] = useState(0);
  const smallPx = headerPx + safePx;

  // Focus moves into the panel when it opens and back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    (focusTitle ? heading.current : dialog.current)?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
    // Only on open: the panel keeps its focus target for its whole life.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node;
      scrollRef?.(node);
    },
    [scrollRef],
  );

  /**
   * Header + the content's own height + the scroll box's vertical padding: half and full never grow past it (S5). The
   * scroll box itself is sized by the panel, so its `scrollHeight` cannot tell; the inner wrapper is content-sized.
   * 0 = not measurable (jsdom).
   */
  const measureNatural = useCallback(() => {
    const box = content.current;
    const inner = contentInner.current;
    if (!box || !inner) return;
    const style = window.getComputedStyle(box);
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const next = inner.offsetHeight > 0 ? (chrome.current?.offsetHeight ?? 0) + inner.offsetHeight + padding : 0;
    setNatural((current) => (current === next ? current : next));
    const header = dragSurface.current?.offsetHeight ?? 0;
    if (header > 0) setHeaderPx(header);
  }, []);

  // Layout height of the editor root, and the real small height (it includes the safe area, N4). Not recomputed
  // while a text field in the sheet has focus: an older browser that resizes the layout for the keyboard would
  // otherwise shrink the sheet under the finger.
  useLayoutEffect(() => {
    if (!phone) return;
    const root = editorRootOf(dialog.current);
    const read = () => {
      const active = document.activeElement;
      if (isTextEntry(active) && panel.current?.contains(active)) return;
      setVh(layoutHeightOf(root));
      setSafePx(safeProbe.current?.offsetHeight ?? 0);
    };
    read();
    measureNatural();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const observer = new ResizeObserver(read);
    if (root) observer.observe(root);
    else window.addEventListener('resize', read);
    const contentObserver = new ResizeObserver(measureNatural);
    if (contentInner.current) contentObserver.observe(contentInner.current);
    if (chrome.current) contentObserver.observe(chrome.current);
    let focusFrame = 0;
    const focusOut = () => {
      window.cancelAnimationFrame(focusFrame);
      focusFrame = window.requestAnimationFrame(read);
    };
    panel.current?.addEventListener('focusout', focusOut);
    const panelNode = panel.current;
    return () => {
      window.cancelAnimationFrame(focusFrame);
      observer.disconnect();
      contentObserver.disconnect();
      window.removeEventListener('resize', read);
      panelNode?.removeEventListener('focusout', focusOut);
    };
  }, [phone, measureNatural]);

  // Heights in px. A panel shorter than half has one open stop at its natural height (S5).
  const nominal = snapHeights(vh, halfRatio, fullRatio);
  const cap = natural > 0 ? natural : Infinity;
  const single = cap <= nominal.half;
  const fullPx = Math.max(smallPx, Math.min(nominal.full, cap));
  const halfPx = single ? fullPx : Math.max(smallPx, Math.min(nominal.half, cap));
  const heights: Record<SheetSnap, number> = { small: smallPx, half: halfPx, full: fullPx };
  const stops: SheetSnap[] = single ? ['small', 'full'] : ['small', 'half', 'full'];
  const current: SheetSnap = single && snap === 'half' ? 'full' : snap;
  const heightCss = (to: SheetSnap) =>
    to === 'small' ? `calc(${headerPx}px + env(safe-area-inset-bottom))` : `${heights[to]}px`;
  const atSmall = phone && current === 'small';
  const valueText = t(`editor.sheetHeight.${current}`);

  // B2: the settled height, for the bottom row and the placement hints that lift above a small sheet.
  useLayoutEffect(() => {
    const root = editorRootOf(dialog.current);
    if (!root) return;
    root.style.setProperty('--editor-sheet-h', phone ? `${heights[current]}px` : '0px');
  }, [phone, current, heights[current]]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const root = editorRootOf(dialog.current);
    return () => root?.style.setProperty('--editor-sheet-h', '0px');
  }, []);

  // A pick that collapses the sheet while focus is in the (now inert) content hands focus to the handle, and gets it
  // back when the sheet opens again (if that control still exists and focus has not gone elsewhere meanwhile).
  const focusBeforeSmall = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (atSmall) {
      const active = document.activeElement as HTMLElement | null;
      if (active && content.current?.contains(active)) {
        focusBeforeSmall.current = active;
        handle.current?.focus();
      }
      return;
    }
    const previous = focusBeforeSmall.current;
    focusBeforeSmall.current = null;
    const active = document.activeElement;
    if (previous?.isConnected && (active === handle.current || active === document.body)) previous.focus();
  }, [atSmall]);

  // Snap changes not made on the handle (a pick collapsing it, a text field raising it, the rail menu) are announced.
  const changedOnHandle = useRef(false);
  const announcer = useRef<HTMLParagraphElement>(null);
  const announcedSnap = useRef(current);
  useEffect(() => {
    if (announcedSnap.current === current) return;
    announcedSnap.current = current;
    if (changedOnHandle.current) changedOnHandle.current = false;
    else if (phone && announcer.current)
      announcer.current.textContent = `${t('editor.sheetHeight.label')}: ${valueText}`;
  }, [current, phone, t, valueText]);

  const settle = (to: SheetSnap) => {
    if (to !== current) changedOnHandle.current = true;
    const node = panel.current;
    if (node) {
      node.style.transition = '';
      node.style.height = heightCss(to);
    }
    setSheetSnap(to);
  };

  // Drag: pointer capture keeps a drag that leaves the panel on the handle, so the canvas never sees it.
  const drag = useRef<{
    id: number;
    startY: number;
    startHeight: number;
    height: number;
    active: boolean;
    samples: { y: number; t: number }[];
  } | null>(null);
  const frame = useRef(0);
  /** The last pointer sequence moved the sheet: its trailing click on the handle is not a tap. */
  const dragged = useRef(false);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!phone || !panel.current || drag.current) return;
    dragged.current = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if ((event.target as Element).closest('button')) return;
    const height = panel.current.offsetHeight;
    drag.current = {
      id: event.pointerId,
      startY: event.clientY,
      startHeight: height,
      height,
      active: false,
      samples: [{ y: event.clientY, t: event.timeStamp }],
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const dy = event.clientY - d.startY;
    if (!d.active && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
    d.active = true;
    d.samples.push({ y: event.clientY, t: event.timeStamp });
    if (d.samples.length > 32) d.samples.shift();
    d.height = Math.min(heights.full, Math.max(heights.small, d.startHeight - dy));
    if (frame.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0;
      const node = panel.current;
      if (!node || !drag.current) return;
      node.style.transition = 'none';
      node.style.height = `${drag.current.height}px`;
    });
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (frame.current) window.cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!d.active) return;
    dragged.current = true;
    // The release point counts as a sample, so a finger that stopped before lifting does not fling.
    const velocity = cancelled
      ? 0
      : releaseVelocity([...d.samples, { y: event.clientY, t: event.timeStamp }], event.timeStamp);
    const to = resolveSnap(d.height, velocity, vh, heights);
    settle(single && to === 'half' ? 'full' : to);
  };

  // Keyboard contract (N5): ArrowUp/ArrowDown step, Home/End go to the ends; Enter/Space cycle.
  const onHandleKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = Math.max(0, stops.indexOf(current));
    let next: number | null = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = Math.min(stops.length - 1, at + 1);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = Math.max(0, at - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = stops.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') next = (at + 1) % stops.length;
    if (next === null) return;
    event.preventDefault();
    settle(stops[next]!);
  };
  // A tap (or a screen reader's double-tap) on the handle cycles like Enter/Space; the click that ends a drag does not.
  const onHandleClick = () => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    const at = Math.max(0, stops.indexOf(current));
    settle(stops[(at + 1) % stops.length]!);
  };

  return (
    <div
      ref={dialog}
      id={id}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col justify-end outline-none md:pointer-events-auto md:inset-auto md:right-[108px] md:top-[104px] md:block md:w-[420px] md:max-w-[calc(100%-140px)]"
    >
      <div
        ref={panel}
        data-testid="editor-sheet-panel"
        data-snap={phone ? current : undefined}
        style={phone ? { height: heightCss(current) } : undefined}
        className={cn(
          'pointer-events-auto relative flex w-full flex-col overflow-hidden rounded-t-[20px] bg-ink-50 shadow-xl transition-[height] duration-[220ms] ease-out motion-reduce:transition-none md:max-h-[calc(100vh-200px)] md:overflow-visible md:rounded-[20px] md:transition-none',
          FLOAT_SHADOW,
        )}
      >
        {phone && (
          <>
            <div
              ref={safeProbe}
              aria-hidden
              className="pointer-events-none invisible absolute left-0 top-0 w-0"
              style={{ height: 'env(safe-area-inset-bottom)' }}
            />
            <p ref={announcer} className="sr-only" aria-live="polite" data-testid="sheet-announcer" />
          </>
        )}
        <div ref={chrome} className="shrink-0">
          <div
            ref={dragSurface}
            className={cn(phone && 'touch-none select-none')}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => endDrag(event, false)}
            onPointerCancel={(event) => endDrag(event, true)}
            onLostPointerCapture={(event) => endDrag(event, true)}
          >
            {phone && (
              <div className="flex justify-center">
                <div
                  ref={handle}
                  role="slider"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-label={t('editor.sheetHeight.label')}
                  aria-valuemin={0}
                  aria-valuemax={stops.length - 1}
                  aria-valuenow={Math.max(0, stops.indexOf(current))}
                  aria-valuetext={valueText}
                  data-testid="sheet-handle"
                  onKeyDown={onHandleKey}
                  onClick={onHandleClick}
                  className="relative z-10 -mb-6 flex h-11 w-11 cursor-grab justify-center rounded-lg pt-2 outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 active:cursor-grabbing"
                >
                  <span className="h-1 w-10 rounded-full bg-ink-300" aria-hidden />
                </div>
              </div>
            )}
            <div className="flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5">
              <h2
                ref={heading}
                tabIndex={focusTitle ? -1 : undefined}
                className="flex-1 text-[17px] font-semibold outline-none"
              >
                {title}
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label={t('common.close')}
                className="-mr-2 flex size-9 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950 pointer-coarse:size-11"
              >
                <X className="size-[18px]" aria-hidden />
              </button>
            </div>
          </div>
          {tabs && (
            <div inert={atSmall} className={cn('px-5 pb-3', atSmall && 'invisible')}>
              {tabs}
            </div>
          )}
        </div>
        <div
          ref={setContentRef}
          inert={atSmall}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-1 md:pb-5',
            // At small nothing below the title row shows (the safe area under it would otherwise reveal a strip).
            atSmall && 'invisible',
          )}
          onFocus={(event) => {
            if (phone && current !== 'full' && isTextEntry(event.target)) setSheetSnap('full');
          }}
        >
          <div ref={contentInner} data-sheet-content="">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
