import { headingTo, formatLength, type DraftGuide, type DraftPoint, type LengthUnit } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { memo, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { crossingWalls, goalOf, place, typedOf, wrongWith, type Aim, type DrawInput, type Placed } from './drawState';
import { bringIn, fitView, freeLabelAt, labelAt, panBy, scaleOf, startView, toMetres, toPixels, zoomAround, type LabelPlace, type SheetSize, type View } from './drawView';

/** What the bar and the page ask of the sheet, which alone knows the pointer and the view. */
export interface DrawingHandle {
  /** Places the next corner from the fields and the pointer, as Enter does. */
  add: () => void;
  zoom: (factor: number) => void;
  fit: () => void;
  focus: () => void;
  /** Brings the sheet up under the header, above the on-screen keyboard. */
  show: () => void;
}

interface WallDrawingProps {
  ref?: Ref<DrawingHandle>;
  outline: readonly Vec2[];
  input: DrawInput;
  unit: LengthUnit;
  /** `byPointer`: a press on the sheet, not a key or a button. */
  onPlaced: (placed: Placed, byPointer: boolean) => void;
  /** Whether a mouse stands over the sheet: it gives a typed length its direction. */
  onPointing: (pointing: boolean) => void;
  onArrow: (angle: number) => void;
  onDigit: (digit: string) => void;
  onUndo: () => void;
  onOrtho: () => void;
  onEscape: () => void;
  /** A refusal is shown: `onCalm` takes it away once the pointer is on a place that would be taken. */
  refused: boolean;
  onCalm: () => void;
  /** Under the sheet: a refusal or a fault, else the name of the guide, else the hint. */
  alarm: ReactNode;
  hint: ReactNode;
}

/** Pixels around the pointer in which things are caught. A tap is coarse; a finger that aims sees the corner in the magnifier, as a mouse does. */
const CATCH = { fine: 12, tap: 24 };
/** A finger that has moved less still taps. */
const TAP_SLIDE = 10;
/** A finger that rests this long aims: from then on it moves the corner and not the page. */
const HOLD_MS = 220;
const LOUPE = { radius: 58, nearer: 2.5 };
const ARROWS: Record<string, number> = { ArrowRight: 0, ArrowUp: 90, ArrowLeft: 180, ArrowDown: 270 };

interface Pointer {
  /** Pixels in the sheet. */
  at: Vec2;
  finger: boolean;
  /** The finger holds the corner, which is shown in the magnifier. */
  aiming: boolean;
}
type Gesture =
  | { kind: 'press'; id: number; from: Vec2; finger: boolean; aiming: boolean; slid: boolean }
  | { kind: 'pan'; id: number; last: Vec2 }
  /** Two fingers. Nothing is placed until both are gone. */
  | { kind: 'pinch'; middle: Vec2; apart: number };

const between = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const isIn = ([x, y]: Vec2, size: SheetSize) => x >= 0 && y >= 0 && x <= size.w && y <= size.h;

/** The lines of the paper, 1 m and as fine as they stay 8 px apart. One path each, drawn again only when the view moves. */
const Paper = memo(function Paper({ view, size }: { view: View; size: SheetSize }) {
  const height = (view.width * size.h) / size.w;
  const scale = scaleOf(view, size);
  const fine = [0.1, 0.5, 1, 5, 10].find((step) => step * scale >= 8) ?? 50;
  const strong = fine < 1 ? 1 : fine * 5;
  const lines = (step: number) => {
    let d = '';
    for (let i = Math.ceil(view.x / step); i * step <= view.x + view.width; i++) d += `M${i * step} ${view.z}V${view.z + height}`;
    for (let i = Math.ceil(view.z / step); i * step <= view.z + height; i++) d += `M${view.x} ${i * step}H${view.x + view.width}`;
    return d;
  };
  return (
    <>
      <path d={lines(fine)} vectorEffect="non-scaling-stroke" className="fill-none stroke-ink-100 stroke-1" />
      <path d={lines(strong)} vectorEffect="non-scaling-stroke" className="fill-none stroke-ink-300 stroke-1" />
    </>
  );
});

const Walls = memo(function Walls({ outline, crossing }: { outline: readonly Vec2[]; crossing: readonly number[] }) {
  return outline.slice(1).map((to, i) => (
    <line
      key={i}
      data-testid="drawn-wall"
      x1={outline[i]![0]}
      y1={outline[i]![1]}
      x2={to[0]}
      y2={to[1]}
      vectorEffect="non-scaling-stroke"
      strokeLinecap="round"
      className={cn('stroke-4', crossing.includes(i) ? 'stroke-danger-600' : 'stroke-ink-900')}
    />
  ));
});

const LABEL = 'select-none text-[13px] font-semibold [paint-order:stroke] stroke-ink-50 stroke-[4] tabular-nums';
/** Shorter walls on the screen have no length beside them. */
const LABELLED_PX = 30;
function Label({ at, live, children }: { at: LabelPlace; live?: 'good' | 'wrong'; children: string }) {
  return (
    <text
      data-testid={live ? 'live-length' : 'drawn-length'}
      x={at.x}
      y={at.y}
      textAnchor={at.anchor}
      dominantBaseline="middle"
      className={cn(LABEL, live === 'wrong' ? 'fill-danger-600' : live ? 'fill-emerald-700' : 'fill-ink-700')}
    >
      {children}
    </text>
  );
}
/** The lengths of the drawn walls, each at its place on the sheet. */
const drawnLengths = (outline: readonly Vec2[], view: View, size: SheetSize, unit: LengthUnit, language: string) =>
  outline.slice(1).flatMap((to, i) => {
    const [a, b] = [toPixels(view, size, outline[i]!), toPixels(view, size, to)];
    const text = `${formatLength(between(outline[i]!, to), unit, language)} ${unit}`;
    return between(a, b) < LABELLED_PX ? [] : [{ i, text, at: labelAt(a, b, text) }];
  });

/** Corners and lengths keep their size at every zoom. */
const Marks = memo(function Marks({ outline, view, size, unit }: { outline: readonly Vec2[]; view: View; size: SheetSize; unit: LengthUnit }) {
  const { i18n } = useTranslation();
  const at = outline.map((p) => toPixels(view, size, p));
  return (
    <>
      {drawnLengths(outline, view, size, unit, i18n.resolvedLanguage ?? 'tr').map(({ i, text, at: place }) => (
        <Label key={i} at={place}>{text}</Label>
      ))}
      {at.map(([x, y], i) => (
        <circle key={i} data-testid="drawn-corner" cx={x} cy={y} r={i === 0 ? 7 : 5} className="fill-emerald-500 stroke-white stroke-2" />
      ))}
    </>
  );
});

function Guide({ guide, view }: { guide: DraftGuide; view: View }) {
  const { through, dir } = guide;
  const nearest = (view.x + view.width / 2 - through[0]) * dir[0] + (view.z + view.width / 2 - through[1]) * dir[1];
  const end = (by: number): Vec2 => [through[0] + dir[0] * (nearest + by), through[1] + dir[1] * (nearest + by)];
  const [a, b] = [end(-2 * view.width), end(2 * view.width)];
  return <line data-testid="guide" data-kind={guide.kind} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} vectorEffect="non-scaling-stroke" className="stroke-emerald-600 stroke-1" />;
}

/**
 * PRO-V2-14: the sheet a room outline is drawn on, wall by wall, with a mouse, a finger or the keys. Pointer moves stay in here and draw only the
 * wall that is being placed: the page, the paper and the walls that stand are not drawn again.
 *
 * With a finger: a tap places a corner. A swipe up or down scrolls the page, as beside the sheet. A finger that rests or slides sideways aims: it
 * moves the corner, which a magnifier in the other corner of the sheet shows, and lifting it places it; outside the sheet it places nothing.
 * Two fingers move the view.
 */
export function WallDrawing({ ref, outline, input, unit, onPlaced, onPointing, onArrow, onDigit, onUndo, onOrtho, onEscape, refused, onCalm, alarm, hint }: WallDrawingProps) {
  const { t, i18n } = useTranslation();
  const sheetId = `sheet-${useId().replace(/[^\w-]/g, '')}`;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<SheetSize>({ w: 0, h: 0 });
  const [first] = useState(outline);
  const [moved, setMoved] = useState<View | null>(null);
  const [pointer, setPointer] = useState<Pointer | null>(null);
  const [keys, setKeys] = useState({ shift: false, alt: false });
  const start = useMemo(() => startView(first, size), [first, size]);
  const view = moved ?? start;

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => setSize((old) => (old.w === element.clientWidth && old.h === element.clientHeight ? old : { w: element.clientWidth, h: element.clientHeight }));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const aimAt = (at: Vec2, coarse: boolean, now: { shift: boolean; alt: boolean }): Aim | null => {
    const metres = isIn(at, size) ? toMetres(view, size, at) : null;
    return metres && { pointer: metres, radius: (coarse ? CATCH.tap : CATCH.fine) / scaleOf(view, size), ortho: input.ortho !== now.shift, snap: input.snap && !now.alt };
  };
  const read = typedOf(input);
  const typed = 'typed' in read ? read.typed : {};
  const aim = pointer && aimAt(pointer.at, pointer.finger && !pointer.aiming, keys);
  const last = outline[outline.length - 1];
  const found = goalOf(outline, typed, aim);
  // On the last corner itself, where the mouse rests after a click, there is no wall to show. A second click there is still refused by `place`.
  const goal: DraftPoint | null = typeof found === 'string' || (found && last && headingTo(last, found.point) === null) ? null : found;
  const wrong = goal ? wrongWith(outline, goal) : null;

  const submit = (from: Aim | null, byPointer = false) => {
    if ('refusal' in read) return onPlaced({ refusal: read.refusal }, byPointer);
    // The first corner needs no pointer: it goes to the middle of what is seen.
    const middle = outline.length === 0 && !from ? aimAt([size.w / 2, size.h / 2], false, { shift: false, alt: false }) : null;
    const placed = place(outline, typed, from ?? middle);
    if (placed.outline) setMoved(bringIn(view, size, placed.outline));
    onPlaced(placed, byPointer);
  };
  /** Where the pointer is now. */
  const pointAt = (to: Pointer) => {
    setPointer(to);
    if (!refused || 'refusal' in read) return;
    const there = goalOf(outline, typed, aimAt(to.at, to.finger && !to.aiming, keys));
    if (there && typeof there !== 'string' && !wrongWith(outline, there)) onCalm();
  };
  const zoom = (factor: number, at?: Vec2) => {
    const metres = toMetres(view, size, at ?? [size.w / 2, size.h / 2]);
    if (metres) setMoved(zoomAround(view, factor, metres));
  };
  useImperativeHandle(ref, () => ({
    add: () => submit(aim),
    zoom: (factor) => zoom(factor),
    fit: () => setMoved(fitView(outline, size)),
    focus: () => box.current?.focus({ preventScroll: true }),
    show: () => box.current?.scrollIntoView({ block: 'start' }),
  }));

  const pointing = pointer !== null && !pointer.finger;
  useEffect(() => {
    onPointing(pointing);
    return () => onPointing(false);
  }, [pointing, onPointing]);

  // Shift and Alt change what the next press does, so the preview follows them while the pointer rests.
  useEffect(() => {
    const follow = (event: globalThis.KeyboardEvent) => setKeys((old) => (old.shift === event.shiftKey && old.alt === event.altKey ? old : { shift: event.shiftKey, alt: event.altKey }));
    const release = () => setKeys({ shift: false, alt: false });
    window.addEventListener('keydown', follow);
    window.addEventListener('keyup', follow);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', follow);
      window.removeEventListener('keyup', follow);
      window.removeEventListener('blur', release);
    };
  }, []);

  const gesture = useRef<Gesture | null>(null);
  const fingers = useRef(new Map<number, Vec2>());
  const hold = useRef(0);
  const space = useRef(false);
  const frame = useRef(0);
  /** What the next frame does: of the many moves of a pointer only the last one counts. */
  const next = useRef<(() => void) | null>(null);
  const inFrame = (work: () => void) => {
    next.current = work;
    frame.current ||= requestAnimationFrame(() => {
      frame.current = 0;
      next.current?.();
      next.current = null;
    });
  };
  const dropFrame = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    next.current = null;
  };
  useEffect(() => () => { cancelAnimationFrame(frame.current); window.clearTimeout(hold.current); }, []);

  const at = (event: { clientX: number; clientY: number }): Vec2 => {
    const rect = box.current!.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  const spread = () => {
    const [a, b] = [...fingers.current.values()] as [Vec2, Vec2];
    return { middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Vec2, apart: Math.max(1, between(a, b)) };
  };
  const stopHolding = () => window.clearTimeout(hold.current);

  const onPointerDown = (event: PointerEvent) => {
    const here = at(event);
    if (event.pointerType === 'mouse') {
      if (event.button === 1 || (event.button === 0 && space.current)) {
        gesture.current = { kind: 'pan', id: event.pointerId, last: here };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not capturable */ }
      } else if (event.button === 0) gesture.current = { kind: 'press', id: event.pointerId, from: here, finger: false, aiming: false, slid: false };
      return;
    }
    fingers.current.set(event.pointerId, here);
    stopHolding();
    if (fingers.current.size === 2) {
      dropFrame();
      setPointer(null);
      gesture.current = { kind: 'pinch', ...spread() };
    }
    if (fingers.current.size !== 1) return;
    const press: Gesture = { kind: 'press', id: event.pointerId, from: here, finger: true, aiming: false, slid: false };
    gesture.current = press;
    setPointer({ at: here, finger: true, aiming: false });
    hold.current = window.setTimeout(() => {
      if (gesture.current !== press || press.slid) return;
      press.aiming = true;
      setPointer((old) => old && { ...old, aiming: true });
    }, HOLD_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    const here = at(event);
    const now = gesture.current;
    if (now?.kind === 'pinch') {
      if (!fingers.current.has(event.pointerId)) return;
      fingers.current.set(event.pointerId, here);
      if (fingers.current.size < 2) return;
      inFrame(() => {
        const to = spread();
        const from = { middle: now.middle, apart: now.apart };
        Object.assign(now, to);
        setMoved((old) => {
          const panned = panBy(old ?? view, size, to.middle[0] - from.middle[0], to.middle[1] - from.middle[1]);
          return zoomAround(panned, to.apart / from.apart, toMetres(panned, size, to.middle)!);
        });
      });
    } else if (now?.kind === 'pan' && event.buttons !== 0) {
      inFrame(() => {
        const by = [here[0] - now.last[0], here[1] - now.last[1]] as const;
        now.last = here;
        setMoved((old) => panBy(old ?? view, size, by[0], by[1]));
      });
    } else if (event.pointerType === 'mouse') {
      // The button was let go where no event came from, outside the window: the view does not go on moving.
      if (now?.kind === 'pan') gesture.current = null;
      inFrame(() => pointAt({ at: here, finger: false, aiming: false }));
    } else if (now?.kind === 'press' && now.id === event.pointerId) {
      const [dx, dy] = [Math.abs(here[0] - now.from[0]), Math.abs(here[1] - now.from[1])];
      if (!now.aiming && Math.max(dx, dy) > TAP_SLIDE) {
        // Up or down is the page's: the browser scrolls and cancels the pointer. Sideways is ours.
        if (dx >= dy && !now.slid) now.aiming = true;
        else now.slid = true;
        stopHolding();
      }
      inFrame(() => (now.slid ? setPointer(null) : pointAt({ at: here, finger: true, aiming: now.aiming })));
    }
  };

  /** A finger is gone. Work that waits for the next frame counted on it; the fingers that stay go on from where they are. */
  const lift = (event: PointerEvent) => {
    const finger = fingers.current.delete(event.pointerId);
    const now = gesture.current;
    if (finger && now?.kind === 'pinch') {
      dropFrame();
      if (fingers.current.size > 1) Object.assign(now, spread());
    }
    return finger;
  };

  const onPointerUp = (event: PointerEvent) => {
    const here = at(event);
    const now = gesture.current;
    const finger = lift(event);
    if (now?.kind === 'pinch' && fingers.current.size > 0) return;
    if (finger) stopHolding();
    if (now && now.kind !== 'pinch' && now.id !== event.pointerId) return;
    gesture.current = null;
    if (finger) {
      dropFrame();
      setPointer(null);
    }
    if (now?.kind !== 'press' || now.slid) return;
    const target = aimAt(here, now.finger && !now.aiming, { shift: event.shiftKey, alt: event.altKey });
    if (target) submit(target, true);
  };

  const cancel = (event: PointerEvent) => {
    lift(event);
    stopHolding();
    if (fingers.current.size > 0) return;
    gesture.current = null;
    dropFrame();
    setPointer(null);
  };

  /** The three things React cannot refuse, because it listens passively: the page's scrolling and zooming under a gesture of ours. */
  const onWheel = useRef<(event: WheelEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    onWheel.current = (event) => {
      // A wheel over a sheet nobody is working on scrolls the page.
      if (!event.ctrlKey && !event.metaKey && document.activeElement !== box.current) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
      const here = at(event);
      setMoved((old) => zoomAround(old ?? view, factor, toMetres(old ?? view, size, here) ?? [0, 0]));
    };
  });
  useEffect(() => {
    const element = box.current!;
    const wheel = (event: WheelEvent) => onWheel.current(event);
    const hold = (event: TouchEvent) => {
      const now = gesture.current;
      if (event.cancelable && (event.touches.length > 1 || now?.kind === 'pinch' || (now?.kind === 'press' && now.aiming))) event.preventDefault();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('touchstart', hold, { passive: false });
    element.addEventListener('touchmove', hold, { passive: false });
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', hold);
      element.removeEventListener('touchmove', hold);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey) return;
    const arrow = ARROWS[event.key];
    // Held down, a key that does or says something counts once.
    if (event.repeat && (arrow !== undefined || ['Enter', 'Backspace', 'F8', 'Escape'].includes(event.key))) return event.preventDefault();
    if (event.key === 'Enter') submit(aim);
    else if (arrow !== undefined) onArrow(arrow);
    else if (/^\d$/.test(event.key)) onDigit(event.key);
    else if (event.key === 'Backspace') onUndo();
    else if (event.key === 'F8') onOrtho();
    else if (event.key === 'Escape') onEscape();
    else if (event.key === ' ') space.current = true;
    else return;
    event.preventDefault();
  };

  const crossing = useMemo(() => crossingWalls(outline), [outline]);
  const scale = scaleOf(view, size);
  const language = i18n.resolvedLanguage ?? 'tr';
  const heading = goal && last ? headingTo(last, goal.point) : null;
  const live = goal && last && heading !== null ? `${formatLength(between(last, goal.point), unit, language)} ${unit} · ${(Math.round(heading * 10) / 10).toLocaleString(language)}°` : null;
  const name = goal && (goal.snap === 'end' || goal.snap === 'middle' || goal.snap === 'perpendicular' || goal.snap === 'intersection') ? t(`rooms.draw.guides.${goal.snap}`) : null;
  const liveWall = goal && (
    <>
      {goal.guides.map((guide, i) => <Guide key={i} guide={guide} view={view} />)}
      {last && (
        <line x1={last[0]} y1={last[1]} x2={goal.point[0]} y2={goal.point[1]} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeDasharray="8 6" className={cn('stroke-3', wrong ? 'stroke-danger-600' : 'stroke-emerald-600')} />
      )}
    </>
  );
  const transform = `matrix(${scale} 0 0 ${scale} ${-view.x * scale} ${-view.z * scale})`;
  const goalAt = goal && toPixels(view, size, goal.point);
  const lastAt = last && toPixels(view, size, last);
  const taken = useMemo(() => drawnLengths(outline, view, size, unit, language).map(({ at }) => at.box), [outline, view, size, unit, language]);
  const liveAt = live && goalAt && lastAt && between(lastAt, goalAt) >= LABELLED_PX ? freeLabelAt(lastAt, goalAt, live, taken, size) : null;
  const loupe = pointer?.aiming && size.w > 0 && isIn(pointer.at, size) ? { x: pointer.at[0] < size.w / 2 ? size.w - LOUPE.radius - 8 : LOUPE.radius + 8, y: LOUPE.radius + 8, of: goal?.point ?? toMetres(view, size, pointer.at)! } : null;
  const near = scale * LOUPE.nearer;

  return (
    <div>
      <div
        ref={box}
        data-testid="wall-drawing"
        role="application"
        aria-label={t('rooms.configurator.gridLabel')}
        aria-describedby={`${sheetId}-keys`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => { if (event.key === ' ') space.current = false; }}
        onBlur={() => { space.current = false; }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={cancel}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse' && gesture.current?.kind !== 'pan') cancel(event); }}
        // The middle button would start the browser's own scrolling, a long press its menu.
        onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
        onContextMenu={(event) => { if (gesture.current) event.preventDefault(); }}
        className="peer aspect-[5/4] w-full cursor-crosshair touch-pan-y select-none overflow-hidden rounded-xl bg-ink-50 outline-none [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 scroll-mb-72 scroll-mt-20 md:scroll-mb-40"
      >
        {size.w > 0 && (
          <svg width={size.w} height={size.h} className="pointer-events-none block" aria-hidden>
            {/* Everything in metres hangs on this one transform, so that a plan drawing under the walls would move with them. */}
            <g transform={transform}>
              <g id={sheetId}>
                <Paper view={view} size={size} />
                <Walls outline={outline} crossing={crossing} />
              </g>
              {liveWall}
            </g>
            <Marks outline={outline} view={view} size={size} unit={unit} />
            {goal?.closes && goalAt && <circle data-testid="closes" cx={goalAt[0]} cy={goalAt[1]} r={14} className={cn('stroke-2', wrong ? 'fill-danger-600/20 stroke-danger-600' : 'fill-emerald-500/20 stroke-emerald-600')} />}
            {goalAt && !goal?.closes && <circle data-testid="next-corner" cx={goalAt[0]} cy={goalAt[1]} r={4} className={wrong ? 'fill-danger-600' : 'fill-emerald-600'} />}
            {live && liveAt && !loupe && <Label at={liveAt} live={wrong ? 'wrong' : 'good'}>{live}</Label>}
            {loupe && (
              <g data-testid="loupe">
                <clipPath id={`${sheetId}-loupe`}><circle cx={loupe.x} cy={loupe.y} r={LOUPE.radius} /></clipPath>
                <g clipPath={`url(#${sheetId}-loupe)`}>
                  <circle cx={loupe.x} cy={loupe.y} r={LOUPE.radius} className="fill-ink-50" />
                  <g transform={`matrix(${near} 0 0 ${near} ${loupe.x - loupe.of[0] * near} ${loupe.y - loupe.of[1] * near})`}>
                    <use href={`#${sheetId}`} />
                    {liveWall}
                  </g>
                  <path d={`M${loupe.x - 12} ${loupe.y}h24M${loupe.x} ${loupe.y - 12}v24`} className={cn('fill-none stroke-2', wrong ? 'stroke-danger-600' : 'stroke-emerald-600')} />
                </g>
                <circle cx={loupe.x} cy={loupe.y} r={LOUPE.radius} className="fill-none stroke-ink-300 stroke-2" />
                {live && <text x={loupe.x} y={loupe.y + LOUPE.radius + 16} textAnchor="middle" data-testid="live-length" className={cn(LABEL, wrong ? 'fill-danger-600' : 'fill-emerald-700')}>{live}</text>}
              </g>
            )}
          </svg>
        )}
      </div>
      {/* Always two lines high: nothing below moves when a sentence comes or goes. */}
      <div className={cn('mt-2 min-h-10 text-sm text-ink-500', !alarm && !name && 'peer-focus-visible:hidden')}>{alarm ? <span className="text-danger-600">{alarm}</span> : name ? <span data-testid="guide-name" className="font-medium text-emerald-700">{name}</span> : hint}</div>
      {/* Read with the sheet; seen in the place of the hint by those who came to it with the keyboard. */}
      <p id={`${sheetId}-keys`} className={cn('sr-only', !alarm && !name && 'peer-focus-visible:not-sr-only peer-focus-visible:mt-2 peer-focus-visible:min-h-10 peer-focus-visible:text-sm peer-focus-visible:text-ink-500')}>{t('rooms.draw.keys')}</p>
    </div>
  );
}
