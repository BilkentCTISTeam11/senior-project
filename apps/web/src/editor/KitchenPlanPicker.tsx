/**
 * CV3-05a §6.1 (3) — the Mutfak tool's wall picker: the room plan as an SVG with 44 px tap bands on the room walls and
 * on each face of a partition, doors in red, windows in blue, no-go items (radiator, combi, water heater, air
 * conditioner) in grey with their names, walls that already hold a run dimmed and picked walls numbered in chain order.
 * Screen readers get the same choice as a button list ("Duvar 2 · 3,00 m").
 */
import { Info } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  footprintCorners,
  itemDims,
  KITCHEN_NO_GO,
  kitchenChain,
  layoutRuns,
  resolveWall,
  runWallKey,
  type WallSegment,
} from '@keyif/scene-engine';
import type { KitchenRunWallRef, Vec2 } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import { dimsOf, useEditorStore } from './editor.store';
import { selectSteadyScene } from './kitchenPreview';

export const wallRefKey = (ref: KitchenRunWallRef) => ('wallId' in ref ? `w:${ref.wallId}` : `s:${ref.structureId}:${ref.side}`);

interface Choice {
  ref: KitchenRunWallRef;
  key: string;
  segment: WallSegment;
  /** Shown to people: the room wall's number, or the partition and its face. */
  label: string;
  /** The short text drawn on the wall in the plan: the room wall's number, or the partition number and face ("1A"). */
  tag: string;
  hasRun: boolean;
}

/** Every pickable wall of the room: the room walls (by id) and both faces of each partition. */
export function useWallChoices(): Choice[] {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const templates = useEditorStore((s) => s.templates);
  return useMemo(() => {
    if (!room || !scene) return [];
    const occupied = new Set<string>();
    for (const l of layoutRuns(room, scene, null, templates).runs.values()) if (l.frame && l.members.length && l.run.kind === 'BASE') occupied.add(runWallKey(l));
    const out: Choice[] = [];
    (room.walls ?? []).forEach((wall, index) => {
      const ref = { wallId: wall.id };
      const r = resolveWall(room, ref);
      if (r) out.push({ ref, key: wallRefKey(ref), segment: r.segment, label: t('editor.kitchen.pick.wall', { n: index + 1 }), tag: String(index + 1), hasRun: occupied.has(wallRefKey(ref)) });
    });
    (room.structures ?? [])
      .filter((st) => st.kind === 'WALL')
      .forEach((st, k) =>
        (['A', 'B'] as const).forEach((side) => {
          const ref = { structureId: st.id, side };
          const r = resolveWall(room, ref);
          if (r) out.push({ ref, key: wallRefKey(ref), segment: r.segment, label: t('editor.kitchen.pick.face', { n: k + 1, side }), tag: `${k + 1}${side}`, hasRun: occupied.has(wallRefKey(ref)) });
        }),
      );
    return out;
  }, [room, scene, templates, t]);
}

/** Distance (m) from a point to a wall segment. */
function distanceToSegment(x: number, z: number, seg: WallSegment): number {
  const [ax, az] = seg.start;
  const [bx, bz] = seg.end;
  const len2 = (bx - ax) ** 2 + (bz - az) ** 2;
  const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / len2));
  return Math.hypot(x - (ax + k * (bx - ax)), z - (az + k * (bz - az)));
}

const metres = (m: number, lng: string) => `${m.toLocaleString(lng.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;

/** CV3-11-6: the picker's "line" mode: taps on the plan give points (1 cm), the walls only show the clearance a point must keep. */
export interface PlanLine {
  /** Metres from every wall, drawn as a red band. */
  clearance: number;
  segments: { a: Vec2; b: Vec2 }[];
  start: Vec2 | null;
  hover: Vec2 | null;
  onPoint: (p: Vec2) => void;
  onHover: (p: Vec2 | null) => void;
}

/**
 * `compact` (CV3-09m 09m1, the storage tool): the legend is one line with an (i) toggle for the full one, and a wall chip reads
 * "Duvar 1 · 4,00 m" (no chain order: one wardrobe has no sequence to read). Off (the kitchen), nothing changes.
 */
export function KitchenPlanPicker({
  picks,
  onToggle,
  compact = false,
  roomWallsOnly = false,
  line,
}: {
  picks: KitchenRunWallRef[];
  onToggle: (ref: KitchenRunWallRef) => void;
  compact?: boolean;
  /** CV3-10-3 (the wall tool): only the room walls are offered (a wall zone is keyed by a room wall id; partitions take none). */
  roomWallsOnly?: boolean;
  line?: PlanLine;
}) {
  const { t, i18n } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const products = useEditorStore((s) => s.products);
  const allChoices = useWallChoices();
  const choices = useMemo(() => (roomWallsOnly ? allChoices.filter((c) => 'wallId' in c.ref) : allChoices), [allChoices, roomWallsOnly]);
  const hasRunId = useId();
  const legendId = useId();
  const [legendOpen, setLegendOpen] = useState(false);
  // Review m1/m2: the SVG's own scale (px per metre), so bands and labels are sized in screen pixels.
  const svg = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((b) => (b.width === r.width && b.height === r.height ? b : { width: r.width, height: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Numbered in the chain's own order (the wrap included) when the picks form one; else in tap order.
  const order = useMemo(() => {
    if (!room || !picks.length) return [] as string[];
    const chain = kitchenChain(room, picks);
    return 'refused' in chain ? picks.map(wallRefKey) : chain.walls.map((w) => w.key);
  }, [room, picks]);
  if (!room || !scene) return null;
  const poly = room.floorPolygon;
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
  const pad = 0.6;
  const vbW = Math.max(...xs) - Math.min(...xs) + 2 * pad, vbH = Math.max(...zs) - Math.min(...zs) + 2 * pad;
  const vb = `${Math.min(...xs) - pad} ${Math.min(...zs) - pad} ${vbW} ${vbH}`;
  // Metres per screen pixel (preserveAspectRatio meet); a fallback scale before the first measurement.
  const ppm = box.width > 0 && box.height > 0 ? Math.min(box.width / vbW, box.height / vbH) : 60;
  const px = (n: number) => n / ppm;
  const dims = dimsOf(products);
  const noGo = scene.items.flatMap((item) => {
    const d = itemDims(item, dims);
    const category = dims.get(item.productId)?.categorySlug;
    if (!d || !category || !KITCHEN_NO_GO.has(category)) return [];
    const corners = footprintCorners({ cx: item.position.x, cz: item.position.z, width: d.width, depth: d.depth, rotationY: item.rotationY });
    return [{ id: item.id, corners, name: products[item.productId]?.name ?? category, x: item.position.x, z: item.position.z }];
  });
  // The plan point under the pointer, to 1 cm (the SVG keeps its aspect and centres the view box).
  const pointAt = (e: { clientX: number; clientY: number }): Vec2 | null => {
    const r = svg.current?.getBoundingClientRect();
    if (!r || !r.width || !r.height) return null;
    const scale = Math.min(r.width / vbW, r.height / vbH);
    const x = Math.min(...xs) - pad + (e.clientX - r.left - (r.width - vbW * scale) / 2) / scale;
    const z = Math.min(...zs) - pad + (e.clientY - r.top - (r.height - vbH * scale) / 2) / scale;
    return [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
  };
  const walls = room.walls ?? [];
  // Review a11y m7: what sits on or at each wall (doors, windows, boiler, radiator…) changes what fits: the list says it.
  const featuresOf = (c: Choice): string[] => {
    const out: string[] = [];
    if ('wallId' in c.ref) {
      const index = walls.findIndex((w) => w.id === (c.ref as { wallId: string }).wallId);
      for (const type of ['DOOR', 'WINDOW'] as const) if (room.openings.some((o) => o.wallIndex === index && o.type === type)) out.push(t(`editor.kitchen.pick.feature.${type}`));
    }
    for (const n of noGo) if (distanceToSegment(n.x, n.z, c.segment) < 0.7) out.push(n.name);
    return out;
  };
  return (
    <div className="select-none touch-pan-y" style={{ WebkitTouchCallout: 'none' }}>
      <svg
        ref={svg}
        data-testid="kitchen-plan-picker"
        viewBox={vb}
        className={cn('w-full rounded-xl bg-ink-100', line ? 'h-64 cursor-crosshair md:h-72' : 'h-48 md:h-56')}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden
        onClick={
          line &&
          ((e) => {
            const p = pointAt(e);
            if (p) line.onPoint(p);
          })
        }
        onPointerMove={line && ((e) => e.pointerType === 'mouse' && line.onHover(pointAt(e)))}
      >
        <polygon points={poly.map((p) => p.join(',')).join(' ')} fill="#f7f4ef" stroke="none" />
        {line && (
          // Twice the clearance wide along the outline, clipped to the room: the band no end may fall in.
          <>
            <clipPath id={legendId}>
              <polygon points={poly.map((p) => p.join(',')).join(' ')} />
            </clipPath>
            <polygon data-testid="plan-line-clearance" points={poly.map((p) => p.join(',')).join(' ')} fill="none" stroke="#dc2626" strokeOpacity={0.25} strokeWidth={line.clearance * 2} clipPath={`url(#${legendId})`} />
          </>
        )}
        {noGo.map((n) => (
          <g key={n.id}>
            <polygon points={n.corners.map((c) => c.join(',')).join(' ')} fill="#a8a29e" opacity={0.8} />
            <text x={n.x} y={n.z} fontSize={px(12)} textAnchor="middle" fill="#44403c">{n.name}</text>
          </g>
        ))}
        {choices.map((c) => {
          const index = order.indexOf(c.key);
          const picked = index >= 0;
          const face = 'structureId' in c.ref;
          // Review m1: a partition face's band is one-sided: its 44 px lie wholly on the face's own side, so faces A and
          // B never overlap however thin the partition is.
          const off = face ? px(22) : 0;
          const [sx, sz] = [c.segment.start[0] + c.segment.inwardNormal[0] * off, c.segment.start[1] + c.segment.inwardNormal[1] * off];
          const [ex, ez] = [c.segment.end[0] + c.segment.inwardNormal[0] * off, c.segment.end[1] + c.segment.inwardNormal[1] * off];
          const [vx, vz, wx, wz] = [c.segment.start[0], c.segment.start[1], c.segment.end[0], c.segment.end[1]];
          const mx = (vx + wx) / 2 + c.segment.inwardNormal[0] * px(face ? 54 : 32), mz = (vz + wz) / 2 + c.segment.inwardNormal[1] * px(face ? 54 : 32);
          return (
            <g key={c.key} data-testid={`kitchen-pick-${c.key}`}>
              <line
                x1={vx} y1={vz} x2={wx} y2={wz} stroke={picked ? '#059669' : '#1f1b16'} strokeWidth={picked ? 6 : 3} vectorEffect="non-scaling-stroke" strokeLinecap="round"
                strokeDasharray={c.hasRun ? '6 6' : undefined}
              />
              {/* Review a11y m7: every wall carries its number (the list's "Duvar 2"); the green badge is the chain order. */}
              <text
                x={(vx + wx) / 2 + c.segment.inwardNormal[0] * px(face ? 34 : 14)} y={(vz + wz) / 2 + c.segment.inwardNormal[1] * px(face ? 34 : 14) + px(4)}
                fontSize={px(11)} textAnchor="middle" fill="#4f4840" pointerEvents="none"
              >
                {c.tag}
              </text>
              {/* The 44 px tap band (none while a line is drawn: a tap is a point there). */}
              {!line && <line
                x1={sx} y1={sz} x2={ex} y2={ez} stroke="transparent" strokeWidth={44} vectorEffect="non-scaling-stroke"
                style={{ cursor: 'pointer', pointerEvents: 'stroke' }} onClick={() => onToggle(c.ref)}
              />}
              {picked && (
                <g pointerEvents="none">
                  <circle cx={mx} cy={mz} r={px(11)} fill="#059669" />
                  <text x={mx} y={mz + px(4.5)} fontSize={px(13)} textAnchor="middle" fill="white" fontWeight={600}>{index + 1}</text>
                </g>
              )}
            </g>
          );
        })}
        {room.openings.map((o) => {
          const wall = walls[o.wallIndex] ? resolveWall(room, { wallId: walls[o.wallIndex]!.id })?.segment : undefined;
          if (!wall) return null;
          const a = [wall.start[0] + wall.dir[0] * o.offset, wall.start[1] + wall.dir[1] * o.offset];
          const b = [a[0]! + wall.dir[0] * o.width, a[1]! + wall.dir[1] * o.width];
          return (
            <line key={o.id} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={o.type === 'WINDOW' ? '#2563eb' : '#dc2626'} strokeWidth={6} strokeDasharray={o.type === 'WINDOW' ? '10 4' : undefined} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          );
        })}
        {line && (
          <g pointerEvents="none">
            {line.segments.map((seg, i) => (
              <line key={i} x1={seg.a[0]} y1={seg.a[1]} x2={seg.b[0]} y2={seg.b[1]} stroke="#d97706" strokeWidth={4} vectorEffect="non-scaling-stroke" />
            ))}
            {line.start && line.hover && <line x1={line.start[0]} y1={line.start[1]} x2={line.hover[0]} y2={line.hover[1]} stroke="#059669" strokeWidth={2} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
            {line.start && <circle data-testid="plan-line-start" cx={line.start[0]} cy={line.start[1]} r={px(6)} fill="#059669" />}
          </g>
        )}
      </svg>
      {/* Review a11y m7: a legend (colour is never the only cue: windows are dashed). */}
      {!line && compact && (
        <div className="mt-1.5 flex items-center gap-1 text-xs text-ink-700">
          <span>{t('editor.storage.flow.legendShort')}</span>
          <button
            type="button"
            aria-expanded={legendOpen}
            aria-controls={legendOpen ? legendId : undefined}
            aria-label={t('editor.storage.flow.legendToggle')}
            data-testid="storage-legend-toggle"
            onClick={() => setLegendOpen((v) => !v)}
            className="inline-flex size-11 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100"
          >
            <Info className="size-4" aria-hidden />
          </button>
        </div>
      )}
      {!line && (!compact || legendOpen) && (
        <ul id={legendId} className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-700" data-testid="kitchen-plan-legend">
          <li><span aria-hidden className="mr-1 inline-block h-1 w-4 bg-[#dc2626] align-middle" />{t('editor.kitchen.pick.feature.DOOR')}</li>
          <li><span aria-hidden className="mr-1 inline-block h-1 w-4 border-t-4 border-dashed border-[#2563eb] align-middle" />{t('editor.kitchen.pick.feature.WINDOW')}</li>
          <li><span aria-hidden className="mr-1 inline-block size-2.5 bg-[#a8a29e] align-middle" />{t('editor.kitchen.pick.feature.noGo')}</li>
          <li><span aria-hidden className="mr-1 inline-block h-0 w-4 border-t-[3px] border-dashed border-ink-950 align-middle" />{t('editor.kitchen.pick.feature.hasRun')}</li>
        </ul>
      )}
      <span id={hasRunId} hidden>
        {t('editor.kitchen.chain.hasRun')}
      </span>
      <ul className="mt-2 flex flex-wrap gap-1.5 empty:hidden" aria-label={t('editor.kitchen.pick.list')}>
        {!line && choices.map((c) => {
          const index = order.indexOf(c.key);
          return (
            <li key={c.key}>
              <button
                type="button"
                aria-pressed={index >= 0}
                aria-describedby={c.hasRun ? hasRunId : undefined}
                onClick={() => onToggle(c.ref)}
                className={cn(
                  'h-11 rounded-full border px-3 text-[13px] font-medium',
                  index >= 0 ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-ink-200 bg-ink-50 text-ink-700',
                  c.hasRun && 'border-dashed border-ink-700',
                )}
              >
                {c.label}
                {compact ? ' · ' : ', '}
                {metres(c.segment.length, i18n.language)}
                {featuresOf(c).length ? `, ${featuresOf(c).join(', ')}` : ''}
                {c.hasRun ? `, ${t('editor.kitchen.pick.hasRun')}` : ''}
                {index >= 0 && !compact ? `, ${t('editor.kitchen.pick.order', { n: index + 1 })}` : ''}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
