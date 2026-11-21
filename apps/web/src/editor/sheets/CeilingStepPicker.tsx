import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { deriveSplitRegion, polygonArea, wallsOf } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { labelPoint } from '../polygonLabel';
import type { TransitionDraft } from './ceilingTransitionDraft';

/** A tap within this distance (metres) of a corner snaps to it, within `WALL_SNAP` of a wall to that wall. */
const CORNER_SNAP = 0.15;
const WALL_SNAP = 0.2;
/** A saved point counts as lying on a wall when it is within this distance (metres) of it. */
const ON_WALL = 0.02;
const CEILING_PREFIX = 'editor.ceilingStep';
const round2 = (n: number) => Math.round(n * 100) / 100;

/** One end of the step line, in room coordinates. Which wall it lies on is worked out against the current walls. */
export type StepPoint = { p: Vec2 };
/** The unsaved diagonal step: two points, the side that drops (sign of cross(b − a, p − a)) and the drop in cm. */
export type StepDraft = {
  id: string;
  a: StepPoint | null;
  b: StepPoint | null;
  side: 1 | -1 | null;
  elevation: string;
  /** LV-5e: the "Geçiş" choice; absent means a vertical riser. Carried through every edit of the picker. */
  transition?: TransitionDraft;
};

/** Snaps a room point to the nearest corner, else to the nearest wall (within `tolerance`), else rounds it to 1 cm. */
export function snapStepPoint(p: Vec2, polygon: readonly Vec2[], tolerance = WALL_SNAP): StepPoint {
  const walls = wallsOf(polygon);
  for (const w of walls) {
    if (Math.hypot(p[0] - w.start[0], p[1] - w.start[1]) <= Math.min(CORNER_SNAP, tolerance)) {
      return { p: [w.start[0], w.start[1]] };
    }
  }
  let best: Vec2 | null = null;
  let bestDistance = Infinity;
  for (const w of walls) {
    const along = Math.max(0, Math.min(w.length, (p[0] - w.start[0]) * w.dir[0] + (p[1] - w.start[1]) * w.dir[1]));
    const q: Vec2 = [w.start[0] + w.dir[0] * along, w.start[1] + w.dir[1] * along];
    const distance = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (distance <= tolerance && distance < bestDistance) {
      best = [round2(q[0]), round2(q[1])];
      bestDistance = distance;
    }
  }
  return { p: best ?? [round2(p[0]), round2(p[1])] };
}

/**
 * Sets one end of the line. When the move reverses the direction of a to b, `side` flips with it, so the same
 * physical piece of the room stays the lower one.
 */
export function moveStepPoint(draft: StepDraft, which: 'a' | 'b', point: StepPoint): StepDraft {
  const next = { ...draft, [which]: point };
  const { a, b } = draft;
  if (a && b && draft.side) {
    const [na, nb] = [next.a, next.b] as [StepPoint, StepPoint];
    const dot = (b.p[0] - a.p[0]) * (nb.p[0] - na.p[0]) + (b.p[1] - a.p[1]) * (nb.p[1] - na.p[1]);
    if (dot < 0) next.side = draft.side === 1 ? -1 : 1;
  }
  return next;
}

/** Where a point sits on the current walls: the wall, the nearest corner (its index) and the distance to it. */
function cornerDistance(point: StepPoint, polygon: readonly Vec2[]) {
  let best: { wall: ReturnType<typeof wallsOf>[number]; along: number } | null = null;
  let bestDistance = ON_WALL;
  for (const wall of wallsOf(polygon)) {
    const along = Math.max(0, Math.min(wall.length, (point.p[0] - wall.start[0]) * wall.dir[0] + (point.p[1] - wall.start[1]) * wall.dir[1]));
    const distance = Math.hypot(point.p[0] - (wall.start[0] + wall.dir[0] * along), point.p[1] - (wall.start[1] + wall.dir[1] * along));
    if (distance <= bestDistance) {
      best = { wall, along };
      bestDistance = distance;
    }
  }
  if (!best) return null;
  const { wall, along } = best;
  const fromStart = along <= wall.length / 2;
  return {
    corner: fromStart ? wall.index : (wall.index + 1) % polygon.length,
    distance: Math.max(0, fromStart ? along : wall.length - along),
    wall,
    fromStart,
  };
}

function CornerDistanceField({
  label,
  point,
  polygon,
  onMove,
}: {
  label: string;
  point: StepPoint;
  polygon: readonly Vec2[];
  onMove: (point: StepPoint) => void;
}) {
  const info = cornerDistance(point, polygon);
  const shown = info ? String(Math.round(info.distance * 100)) : '';
  const [text, setText] = useState(shown);
  // Follows the point when it moves from outside (a redraw, a tap), but keeps what is being typed.
  const [lastShown, setLastShown] = useState(shown);
  if (lastShown !== shown) {
    setLastShown(shown);
    if (text.trim() === '' || Number(text) !== Number(shown)) setText(shown);
  }
  if (!info) return null;
  return (
    <Field
      className="min-w-0"
      label={label}
      type="number"
      inputMode="decimal"
      step="1"
      min="0"
      max={String(Math.floor((info.wall.length / 2) * 100))}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const metres = Number(e.target.value) / 100;
        if (e.target.value.trim() === '' || !Number.isFinite(metres) || metres < 0) return;
        const along = info.fromStart ? Math.min(metres, info.wall.length) : Math.max(info.wall.length - metres, 0);
        onMove({ p: [round2(info.wall.start[0] + info.wall.dir[0] * along), round2(info.wall.start[1] + info.wall.dir[1] * along)] });
      }}
    />
  );
}

/** Keyboard route to a point: pick a wall and the distance from its start corner. */
function PlacePoint({
  n,
  polygon,
  onPlace,
  prefix,
}: {
  n: number;
  polygon: readonly Vec2[];
  onPlace: (point: StepPoint) => void;
  prefix: string;
}) {
  const { t } = useTranslation();
  const walls = wallsOf(polygon);
  const [wallIndex, setWallIndex] = useState('0');
  const [distance, setDistance] = useState('');
  const wall = walls[Number(wallIndex)];
  const metres = Number(distance) / 100;
  const valid = Boolean(wall) && distance.trim() !== '' && Number.isFinite(metres) && metres >= 0 && metres <= wall!.length;
  const selectId = useId();
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium text-ink-700">{t(`${prefix}.placePoint`, { n })}</legend>
      <div className="grid min-w-0 grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label htmlFor={selectId} className="block text-sm font-medium text-ink-700">
            {t(`${prefix}.wall`)}
          </label>
          <select
            id={selectId}
            className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3 text-[15px]"
            value={wallIndex}
            onChange={(e) => setWallIndex(e.target.value)}
          >
            {walls.map((w) => (
              <option key={w.index} value={w.index}>
                {t(`${prefix}.wallOption`, { n: w.index + 1 })}
              </option>
            ))}
          </select>
        </div>
        <Field
          className="min-w-0"
          label={t(`${prefix}.distanceFromStart`)}
          type="number"
          inputMode="decimal"
          step="1"
          min="0"
          value={distance}
          onChange={(e) => setDistance(e.target.value)}
        />
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={!valid}
        onClick={() => {
          if (!wall || !valid) return;
          onPlace({ p: [round2(wall.start[0] + wall.dir[0] * metres), round2(wall.start[1] + wall.dir[1] * metres)] });
          setDistance('');
        }}
      >
        {t(`${prefix}.place`)}
      </Button>
    </fieldset>
  );
}

/** The "no longer fits" alert: announced, and focus moves to Move so the options are one key away. */
export function StepGoneAlert({
  onMove,
  onRemove,
  i18nPrefix = CEILING_PREFIX,
  goneKey = 'errors.CEILING_SPLIT_INVALID',
}: {
  onMove: () => void;
  onRemove: () => void;
  /** Where the texts live; the floor (LV-4m) uses `editor.raisedSide` with its own `goneKey`. */
  i18nPrefix?: string;
  goneKey?: string;
}) {
  const { t } = useTranslation();
  const prefix = i18nPrefix;
  const moveRef = useRef<HTMLButtonElement>(null);
  useEffect(() => moveRef.current?.focus(), []);
  return (
    <Alert tone="danger">
      <p>{t(`${prefix}.${goneKey}`)}</p>
      <div className="mt-2 flex gap-2">
        <Button ref={moveRef} type="button" size="sm" variant="secondary" onClick={onMove}>
          {t(`${prefix}.move`)}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onRemove}>
          {t(`${prefix}.remove`)}
        </Button>
      </div>
    </Alert>
  );
}

/**
 * LV-5c: draws a straight ceiling step in the room. Two taps on the plan (or a wall and a distance per point for
 * keyboard users) place the line, snapped to walls and corners; the distance from the nearest corner is editable. Then
 * the dropping side is chosen, then the drop in cm. The preview is the same `deriveSplitRegion` the server uses.
 */
export function CeilingStepPicker({
  floorPolygon,
  draft,
  onChange,
  autoFocus = false,
  showFitError = true,
  i18nPrefix = CEILING_PREFIX,
  showSlopeHint = true,
  wallLabels,
}: {
  floorPolygon: Vec2[];
  draft: StepDraft;
  onChange: (draft: StepDraft) => void;
  autoFocus?: boolean;
  showFitError?: boolean;
  /** Where the texts live: `editor.ceilingStep` (default) or `editor.raisedSide` (LV-4m, the high side of a floor). */
  i18nPrefix?: string;
  /** The slope hint belongs to the ceiling's "Geçiş" choice only. */
  showSlopeHint?: boolean;
  /** LV-8b: the NAMED distances of a point ("Pencere duvarından 120 cm") replace the "cm from corner N" text of its field. Absent = today's text. */
  wallLabels?: (p: Vec2) => string;
}) {
  const { t } = useTranslation();
  const prefix = i18nPrefix;
  const rootRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  // The line is where the ceiling starts to drop only for a slope, so the extra hint is shown only then.
  const sloped = showSlopeHint && Boolean(draft.transition && draft.transition.kind !== 'NONE');
  const groupName = useId();
  useEffect(() => {
    if (autoFocus) rootRef.current?.focus();
  }, [autoFocus]);
  const xs = floorPolygon.map((p) => p[0]);
  const zs = floorPolygon.map((p) => p[1]);
  const pad = 0.3;
  const minX = Math.min(...xs) - pad;
  const minZ = Math.min(...zs) - pad;
  const viewW = Math.max(...xs) - Math.min(...xs) + pad * 2;
  const viewH = Math.max(...zs) - Math.min(...zs) + pad * 2;
  const pts = (polygon: readonly Vec2[]) => polygon.map((p) => p.join(',')).join(' ');
  const { a, b, side } = draft;
  const ready = a && b;
  const pieces = ready
    ? ([1, -1] as const).map((s) => ({ side: s, result: deriveSplitRegion(floorPolygon, { a: a.p, b: b.p, side: s }) }))
    : [];
  const pieceOf = (s: 1 | -1) => pieces.find((piece) => piece.side === s)?.result;
  const fits = Boolean(ready && pieces.every((piece) => piece.result.ok));
  const cutSource = pieces.find((piece) => piece.result.ok)?.result;
  const cut = cutSource?.ok ? cutSource.cut : undefined;
  const lineWidth = viewW / 150;

  const tap = (event: MouseEvent<SVGSVGElement>) => {
    if (ready) return;
    const svg = event.currentTarget;
    let p: Vec2 | null = null;
    // The screen matrix accounts for the letterboxing of `preserveAspectRatio`, so it is right for any box shape.
    const inverse = svg.getScreenCTM?.()?.inverse();
    if (inverse) {
      p = [
        inverse.a * event.clientX + inverse.c * event.clientY + inverse.e,
        inverse.b * event.clientX + inverse.d * event.clientY + inverse.f,
      ];
    } else {
      const rect = svg.getBoundingClientRect();
      if (rect.width && rect.height) {
        p = [minX + ((event.clientX - rect.left) / rect.width) * viewW, minZ + ((event.clientY - rect.top) / rect.height) * viewH];
      }
    }
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    const snapped = snapStepPoint(p, floorPolygon);
    onChange(a ? { ...draft, b: snapped } : { ...draft, a: snapped });
  };
  const place = (point: StepPoint) => onChange(a ? { ...draft, b: point } : { ...draft, a: point });
  const nextPointNumber = !a ? 1 : !b ? 2 : 0;

  return (
    <div ref={rootRef} tabIndex={-1} className="min-w-0 space-y-3 outline-none" data-testid="ceiling-step-picker">
      <p id={hintId} className="text-xs text-ink-500">
        {ready ? t(`${prefix}.pickSide`) : sloped ? `${t(`${prefix}.tapHint`)} ${t(`${prefix}.slopeHint`)}` : t(`${prefix}.tapHint`)}
      </p>
      <svg
        data-testid="ceiling-step-plan"
        viewBox={`${minX} ${minZ} ${viewW} ${viewH}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t(`${prefix}.planLabel`)}
        aria-describedby={hintId}
        className="max-h-64 w-full touch-manipulation rounded-lg bg-ink-100"
        style={{ aspectRatio: `${viewW} / ${viewH}` }}
        onClick={tap}
      >
        <polygon points={pts(floorPolygon)} fill="#f7f4ef" stroke="#1f1b16" strokeWidth={lineWidth} />
        {ready &&
          fits &&
          ([1, -1] as const).map((s, index) => {
            const result = pieceOf(s);
            if (!result?.ok) return null;
            const chosen = side === s;
            const [lx, lz] = labelPoint(result.polygon);
            return (
              <g key={s}>
                <polygon
                  data-testid={`ceiling-step-side-${index + 1}`}
                  points={pts(result.polygon)}
                  fill={chosen ? '#c9d8e8' : index === 0 ? '#f0dfc2' : '#d9e6cf'}
                  fillOpacity={chosen ? 0.85 : 0.6}
                  stroke={chosen ? '#3a5f86' : '#6b6560'}
                  strokeWidth={chosen ? lineWidth * 1.5 : lineWidth * 0.8}
                  strokeDasharray={chosen ? undefined : `${lineWidth * 2} ${lineWidth * 2}`}
                  className="cursor-pointer"
                  onClick={(event) => {
                    event.stopPropagation();
                    onChange({ ...draft, side: s });
                  }}
                />
                <text
                  x={lx}
                  y={lz}
                  fontSize={Math.max(0.2, viewW / 20)}
                  fontWeight={700}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="#1f1b16"
                  pointerEvents="none"
                >
                  {index + 1}
                </text>
              </g>
            );
          })}
        {cut && (
          <line
            data-testid="ceiling-step-cut"
            x1={cut[0][0]}
            y1={cut[0][1]}
            x2={cut[1][0]}
            y2={cut[1][1]}
            stroke="#3a5f86"
            strokeWidth={lineWidth * 1.5}
            strokeDasharray={`${lineWidth * 4} ${lineWidth * 3}`}
            pointerEvents="none"
          />
        )}
        {ready && !cut && a && b && (
          <line x1={a.p[0]} y1={a.p[1]} x2={b.p[0]} y2={b.p[1]} stroke="#b3261e" strokeWidth={lineWidth} pointerEvents="none" />
        )}
        {[a, b].map(
          (point, index) =>
            point && (
              <circle key={index} cx={point.p[0]} cy={point.p[1]} r={lineWidth * 3} fill="#3a5f86" pointerEvents="none" />
            ),
        )}
      </svg>
      {nextPointNumber > 0 && <PlacePoint key={nextPointNumber} n={nextPointNumber} polygon={floorPolygon} onPlace={place} prefix={prefix} />}
      {(a || b) && (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {[a, b].map((point, index) => {
            if (!point) return null;
            const info = cornerDistance(point, floorPolygon);
            if (!info) {
              return (
                <p key={index} className="text-xs text-ink-500">
                  {t(`${prefix}.pointOpen`, { n: index + 1 })}
                </p>
              );
            }
            return (
              <CornerDistanceField
                key={index}
                label={wallLabels ? t('editor.areaEdit.pointLabel', { n: index + 1, text: wallLabels(point.p) }) : t(`${prefix}.fromCorner`, { n: index + 1, corner: info.corner + 1 })}
                point={point}
                polygon={floorPolygon}
                onMove={(moved) => onChange(moveStepPoint(draft, index === 0 ? 'a' : 'b', moved))}
              />
            );
          })}
        </div>
      )}
      {ready && !fits && showFitError && <Alert tone="danger">{t(`${prefix}.errors.NO_SPLIT`)}</Alert>}
      {ready && fits && (
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="text-sm font-medium text-ink-700">{t(`${prefix}.side`)}</legend>
          <div className="flex min-w-0 flex-wrap gap-2">
            {([1, -1] as const).map((s, index) => {
              const result = pieceOf(s);
              const area = result?.ok ? polygonArea(result.polygon) : 0;
              return (
                <label
                  key={s}
                  className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1 text-sm focus-within:outline-2 focus-within:outline-emerald-500 ${side === s ? 'border-emerald-500 bg-emerald-500/10' : 'border-ink-200 bg-white'}`}
                >
                  <input
                    type="radio"
                    name={groupName}
                    checked={side === s}
                    aria-describedby={hintId}
                    onChange={() => onChange({ ...draft, side: s })}
                  />
                  {t(`${prefix}.sideOption`, { n: index + 1, area: area.toFixed(2) })}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {(a || b) && (
        <Button type="button" size="sm" variant="secondary" onClick={() => onChange({ ...draft, a: null, b: null, side: null })}>
          {t(`${prefix}.redraw`)}
        </Button>
      )}
      <Field
        className="min-w-0"
        label={t(`${prefix}.drop`)}
        type="number"
        inputMode="decimal"
        step="1"
        min="2"
        max="100"
        value={draft.elevation}
        onChange={(e) => onChange({ ...draft, elevation: e.target.value })}
      />
    </div>
  );
}
