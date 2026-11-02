import { X } from 'lucide-react';
import {
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';

export type SheetSnap = 'peek' | 'half' | 'full';
export const SHEET_SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional strip rendered under the title (e.g. the room panel's tabs). */
  tabs?: ReactNode;
  /** No dim layer on phones: the viewport stays interactive (orbit, pinch) above the sheet. */
  modeless?: boolean;
  /**
   * Phones (below md, not the short side-panel layout): the sheet snaps to peek / half / full. Drag the grab bar or the
   * title row, tap the grab bar, or use its keys. md and the short layout render exactly as without it.
   */
  resizable?: boolean;
  /** The snap the sheet opens at, and returns to whenever `snapKey` changes. */
  defaultSnap?: SheetSnap;
  /** A change (e.g. the AI phase) resets the sheet to `defaultSnap`; otherwise it keeps the user's last snap. */
  snapKey?: string;
  /** 44 px close button (the shared one is 36 px). */
  largeClose?: boolean;
  /** Reads `visualViewport` and pads the sheet by the on-screen keyboard (iOS WKWebView overlays it). */
  keyboardInset?: boolean;
  testId?: string;
}

/** A phone held sideways: the usual panels would leave 160 to 190 px of height. */
const SHORT_VIEWPORT = '(max-height: 480px)';
/** Tailwind `md`: the floating 420 px panel. */
const MD_UP = '(min-width: 768px)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Movement below this (px) is a tap. */
const TAP_SLOP = 6;
/** px/ms: a faster release moves one snap in its direction. */
const FLING_SPEED = 0.5;
/** The release speed is measured over the last this many ms. */
const FLING_WINDOW = 100;
/** A release this far (px) below peek closes the sheet. */
const CLOSE_BELOW_PEEK = 64;
/** Gap (px) kept above the full sheet, on top of the safe-area inset. */
const TOP_GAP = 12;
/** Peek floor (px) when the content has no sticky footer. */
const PEEK_FLOOR = 220;

function useMediaQuery(query: string): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

export type SnapHeights = Record<SheetSnap, number>;

/**
 * Snap heights for a wrapper of height `H`. peek fits the header and the sticky footer (`footerH`, null without one;
 * then 220 px) and is at least 30 % of `H`; half is 52 %; full leaves the safe-area inset plus 12 px above the sheet.
 */
export function snapHeights({ H, headerH, footerH, topInset }: { H: number; headerH: number; footerH: number | null; topInset: number }): SnapHeights {
  const full = Math.max(0, H - topInset - TOP_GAP);
  const peek = Math.min(full, Math.max(0.3 * H, footerH === null ? PEEK_FLOOR : headerH + footerH + 8));
  const half = Math.min(full, Math.max(peek, 0.52 * H));
  return { peek, half, full };
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !['radio', 'checkbox', 'button', 'submit'].includes(target.type));

interface Drag {
  id: number;
  startY: number;
  startH: number;
  h: number;
  moved: boolean;
  onHandle: boolean;
  heights: SnapHeights;
  samples: { h: number; t: number }[];
}

/**
 * Editor panel. From md up it floats to the left of the tool rail (Figma "CatalogPanel" /
 * "CostSummaryPanel": 420 px, 20 px radius) and does not block the viewport; on phones it is a
 * bottom sheet over a dimmed viewport (FR-MOB-06). On a short (landscape phone) viewport it is a full-height side panel
 * on the right instead, so the content keeps a usable height and the viewport stays visible on the left.
 * A `resizable` sheet (AI-12 F1) snaps to peek / half / full on phones.
 */
export function Sheet({ title, onClose, children, tabs, modeless, resizable, defaultSnap = 'half', snapKey, largeClose, keyboardInset, testId }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const short = useMediaQuery(SHORT_VIEWPORT);
  const wide = useMediaQuery(MD_UP);
  const reducedMotion = useMediaQuery(REDUCED_MOTION);
  const active = Boolean(resizable) && !short && !wide;

  // The snap resets to `defaultSnap` whenever `snapKey` changes (derived state, no extra effect pass).
  const [snapState, setSnapState] = useState({ key: snapKey, snap: defaultSnap });
  let snap = snapState.snap;
  if (snapState.key !== snapKey) {
    snap = defaultSnap;
    setSnapState({ key: snapKey, snap });
  }

  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const pendingHeight = useRef(0);
  const topInset = useRef<number | null>(null);

  const measure = useCallback((): SnapHeights => {
    const H = dialog.current?.getBoundingClientRect().height || window.innerHeight;
    // The safe-area inset is read once, from a probe element sized `env(safe-area-inset-top)`.
    if (topInset.current === null && probe.current) topInset.current = probe.current.getBoundingClientRect().height;
    const footer = card.current?.querySelector('[data-sheet-footer]');
    return snapHeights({
      H,
      headerH: header.current?.getBoundingClientRect().height ?? 0,
      footerH: footer ? footer.getBoundingClientRect().height : null,
      topInset: topInset.current ?? 0,
    });
  }, []);
  const writeHeight = useCallback((px: number) => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    card.current?.style.setProperty('--sheet-h', `${Math.round(px)}px`);
  }, []);
  /** Pointer moves: at most one style write per frame and no React render. */
  const writeHeightNextFrame = (px: number) => {
    pendingHeight.current = px;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      card.current?.style.setProperty('--sheet-h', `${Math.round(pendingHeight.current)}px`);
    });
  };

  useLayoutEffect(() => {
    if (!active) {
      card.current?.style.removeProperty('--sheet-h');
      return;
    }
    const apply = () => {
      if (!drag.current) writeHeight(measure()[snap]);
    };
    apply();
    const viewport = window.visualViewport;
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    viewport?.addEventListener('resize', apply);
    // The footer (peek's floor) can change size after the snap was applied, e.g. when its content wraps.
    const footer = card.current?.querySelector('[data-sheet-footer]');
    const observer = footer && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    if (footer) observer?.observe(footer);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
      viewport?.removeEventListener('resize', apply);
    };
  }, [active, snap, snapKey, measure, writeHeight]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    const viewport = keyboardInset && typeof window !== 'undefined' ? window.visualViewport : null;
    if (!viewport) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dialog.current?.style.setProperty('--kb-inset', `${Math.round(inset)}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [keyboardInset]);
  // Focus moves into the panel when it opens and back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);

  /** Goes to `next`; also re-applies the height when the snap stays the same (after a drag). */
  const goTo = (next: SheetSnap) => {
    setSnapState({ key: snapKey, snap: next });
    writeHeight(measure()[next]);
  };
  const step = (by: number) => SHEET_SNAPS[Math.min(2, Math.max(0, SHEET_SNAPS.indexOf(snap) + by))]!;
  const cycle = () => goTo(SHEET_SNAPS[(SHEET_SNAPS.indexOf(snap) + 1) % SHEET_SNAPS.length]!);

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    drag.current = null;
    if (card.current) delete card.current.dataset.dragging;
    if (current && event.currentTarget.hasPointerCapture?.(current.id)) event.currentTarget.releasePointerCapture(current.id);
    return current;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // m1: the X keeps its normal click; the drag zone is the grab bar and the title row only.
    if (drag.current || (event.target as Element).closest('button')) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const heights = measure();
    const startH = card.current?.getBoundingClientRect().height || heights[snap];
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = {
      id: event.pointerId,
      startY: event.clientY,
      startH,
      h: startH,
      moved: false,
      onHandle: Boolean(handle.current?.contains(event.target as Node)),
      heights,
      samples: [{ h: startH, t: now() }],
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    const dy = current.startY - event.clientY;
    if (!current.moved && Math.abs(dy) < TAP_SLOP) return;
    if (!current.moved && card.current) card.current.dataset.dragging = 'true';
    current.moved = true;
    current.h = Math.min(current.heights.full, Math.max(0.6 * current.heights.peek, current.startH + dy));
    const t = now();
    current.samples.push({ h: current.h, t });
    while (current.samples.length > 2 && t - current.samples[0]!.t > FLING_WINDOW) current.samples.shift();
    writeHeightNextFrame(current.h);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || event.pointerId !== drag.current.id) return;
    const current = endDrag(event)!;
    if (!current.moved) {
      if (current.onHandle) cycle();
      return;
    }
    const { heights, samples, h } = current;
    const last = samples[samples.length - 1]!;
    const reference = samples.find((s) => s !== last && last.t - s.t <= FLING_WINDOW) ?? samples[samples.length - 2];
    const held = now() - last.t > FLING_WINDOW;
    const speed = !held && reference && last.t > reference.t ? (last.h - reference.h) / (last.t - reference.t) : 0;
    let target: SheetSnap | null;
    if (speed > FLING_SPEED) target = SHEET_SNAPS.find((s) => heights[s] > h + 1) ?? 'full';
    else if (speed < -FLING_SPEED) target = [...SHEET_SNAPS].reverse().find((s) => heights[s] < h - 1) ?? null;
    else if (h < heights.peek - CLOSE_BELOW_PEEK) target = null;
    else target = SHEET_SNAPS.reduce<SheetSnap>((best, s) => (Math.abs(heights[s] - h) < Math.abs(heights[best] - h) ? s : best), 'peek');
    // Below peek: close. In pending and review the job keeps running and the status pill reopens the panel.
    if (target === null) onClose();
    else goTo(target);
  };
  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || event.pointerId !== drag.current.id) return;
    endDrag(event);
    writeHeight(measure()[snap]);
  };
  const onHandleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, () => SheetSnap> = {
      ArrowUp: () => step(1),
      ArrowDown: () => step(-1),
      Home: () => 'peek',
      End: () => 'full',
    };
    if (keys[event.key]) goTo(keys[event.key]!());
    else if (event.key === 'Enter' || event.key === ' ') cycle();
    else return;
    event.preventDefault();
  };
  // M1: the keyboard never shrinks the card (only the `--kb-inset` padding); on a sheet with that padding a text field
  // at peek or half takes the sheet to full first.
  const onFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (snap !== 'full' && isTextField(event.target)) goTo('full');
  };

  const titleRow = (
    <div className="flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5">
      <h2 className="flex-1 text-[17px] font-semibold">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        aria-label={t('common.cancel')}
        className={cn(
          '-mr-2 flex items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950',
          largeClose ? 'size-11' : 'size-9',
        )}
      >
        <X className="size-[18px]" aria-hidden />
      </button>
    </div>
  );

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      data-testid={testId}
      data-layout={short ? 'side' : undefined}
      data-snap={active ? snap : undefined}
      className={cn(
        short
          ? 'absolute bottom-2 right-2 top-2 z-20 flex w-[min(420px,55%)] items-start outline-none md:right-[108px]'
          : 'absolute inset-0 z-20 flex items-end outline-none md:inset-auto md:right-[108px] md:top-[104px] md:block md:w-[420px] md:max-w-[calc(100%-140px)]',
        !short && modeless && 'pointer-events-none md:pointer-events-auto',
      )}
    >
      {!modeless && !short && (
        <button
          type="button"
          aria-label={t('common.cancel')}
          onClick={onClose}
          className="absolute inset-0 bg-ink-950/30 md:hidden"
        />
      )}
      {active && (
        <div ref={probe} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 h-[env(safe-area-inset-top,0px)] w-px" />
      )}
      <div
        ref={card}
        style={keyboardInset ? { paddingBottom: 'var(--kb-inset, 0px)' } : undefined}
        onFocusCapture={active && keyboardInset ? onFocusCapture : undefined}
        className={cn(
          'pointer-events-auto relative flex w-full flex-col bg-ink-50 shadow-xl',
          short
            ? 'max-h-full rounded-[20px]'
            : cn('rounded-t-[20px] md:max-h-[calc(100vh-200px)] md:rounded-[20px]', active ? 'h-[var(--sheet-h)] md:h-auto' : 'max-h-[78%]'),
          active && !reducedMotion && 'transition-[height] duration-200 ease-out motion-reduce:transition-none data-[dragging=true]:transition-none',
          FLOAT_SHADOW,
        )}
      >
        {active ? (
          <div
            ref={header}
            data-sheet-header
            className="touch-none select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onLostPointerCapture={onPointerCancel}
          >
            <div
              ref={handle}
              role="slider"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={t('editor.sheet.resize')}
              aria-valuemin={0}
              aria-valuemax={2}
              aria-valuenow={SHEET_SNAPS.indexOf(snap)}
              aria-valuetext={t(`editor.sheet.snap.${snap}`)}
              data-testid={testId ? `${testId}-handle` : 'sheet-handle'}
              onKeyDown={onHandleKey}
              className="relative z-10 mx-auto -mb-5 flex size-11 cursor-grab items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <span className="h-1 w-10 rounded-full bg-ink-300" aria-hidden />
            </div>
            {titleRow}
          </div>
        ) : (
          <>
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden" aria-hidden />
            {titleRow}
          </>
        )}
        {tabs && <div className="px-5 pb-3">{tabs}</div>}
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1', active && 'overscroll-contain')}>{children}</div>
      </div>
    </div>
  );
}
