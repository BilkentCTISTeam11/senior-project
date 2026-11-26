/**
 * CV3-09 §7.6 (09i) — the interior editor: a to-scale 2D front elevation of the module (bays as columns, zones as cells with an icon
 * and their height in cm, doors hatched, the top box as a band) from `resolveStorageInteriorOf`, and the zone and bay panels under it.
 *
 * Desktop: click or arrow a zone to select it (the 3D view opens what uncovers it and the camera frames it), drag a divider (snaps to
 * 1 cm, stops at the bounds; every move is checked with `setModuleConfig(..., { preview: true })`, the release commits ONE undo step),
 * `Alt` + arrows move a divider by 1 cm, `+` / `−` change the count. Phone (< 768 px): no dragging; the zone panel's and bay panel's
 * 44 px steppers change heights and widths, and a zone drawn smaller than 44 px gets an enlarged invisible hit box.
 * An engine refusal is shown inline in the words of its reason, never clamped silently.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { StorageInterior, StorageZoneFront, StorageZoneKind } from '@keyif/scene-schema';
import { useMediaQuery } from '../lib/useMediaQuery';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText } from './kitchen';
import { PRESS } from './KitchenControls';
import { frameCamera } from './kitchenCamera';
import { StorageBayPanel, StorageZonePanel, type ZoneActions } from './StorageZonePanel';
import { useStorageView } from './storageView.store';
import {
  DRAG_SNAP_MM,
  STEP_MM,
  addBay,
  addZoneAbove,
  applyPreset,
  copyBayToAll,
  defaultInterior,
  equalizeBays,
  hitBox,
  interiorReasons,
  interiorViewOf,
  moveBayDivider,
  moveSelection,
  moveZoneDivider,
  removeBay,
  removeZone,
  setCount,
  setFront,
  setHinge,
  setKind,
  setZoneHeight,
  splitBay,
  stepBayWidth,
  stepZoneHeight,
  validRef,
  zoneFrameOf,
  zoneKeyOf,
  zonesMax,
  type InteriorEdit,
  type InteriorRefusal,
  type InteriorView,
  type ZoneRef,
} from './storageInterior';

const MAX_H_DESKTOP = 360;
/** Handle thickness (px) of a draggable divider. */
const HANDLE_PX = 14;

const refusalText = (t: TFunction, r: InteriorRefusal, view: InteriorView) => t(`editor.storage.interior.refuse.${r}`, { max: zonesMax(view.ctx) });

interface Drag {
  kind: 'h' | 'v';
  bay: number;
  k: number;
  start: { x: number; y: number };
  from: InteriorView;
  last: StorageInterior | null;
}

/** The width of an element, measured once and on every resize (a fallback where nothing is laid out, as in tests). */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(Math.floor(w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export function ZoneGlyph({ kind, n, x, y, w, h }: { kind: StorageZoneKind; n: number; x: number; y: number; w: number; h: number }) {
  if (w < 14 || h < 10) return null;
  if (kind === 'HANG') {
    const ry = y + Math.min(10, h * 0.2);
    return (
      <g stroke="currentColor" strokeWidth={1.5} fill="none" opacity={0.55}>
        <line x1={x + 4} x2={x + w - 4} y1={ry} y2={ry} />
        {[0.3, 0.5, 0.7].map((f) => (
          <path key={f} d={`M ${x + w * f} ${ry} l -4 ${Math.min(h * 0.5, 36)} h 8 z`} />
        ))}
      </g>
    );
  }
  const lines = kind === 'DRAWERS' ? Math.max(0, n - 1) : n;
  return (
    <g stroke="currentColor" strokeWidth={1.5} opacity={0.55}>
      {Array.from({ length: lines }, (_, i) => {
        const ly = y + (h * (i + 1)) / (n + (kind === 'DRAWERS' ? 0 : 1));
        return <line key={i} x1={x + 3} x2={x + w - 3} y1={ly} y2={ly} />;
      })}
      {kind === 'DRAWERS' &&
        Array.from({ length: n }, (_, i) => {
          const cy = y + (h * (i + 0.5)) / n;
          return <line key={`h${i}`} x1={x + w / 2 - 6} x2={x + w / 2 + 6} y1={cy} y2={cy} strokeWidth={2.5} />;
        })}
    </g>
  );
}

export function StorageInteriorEditor({ id }: { id: string }) {
  const { t } = useTranslation();
  const phone = useMediaQuery('(max-width: 767px)');
  const item = useEditorStore((s) => s.scene?.items.find((i) => i.id === id));
  const templates = useEditorStore((s) => s.templates);
  const validation = useEditorStore((s) => s.validation);
  const selection = useEditorStore((s) => s.storageSelection);
  const motion = useStorageView((s) => s.motion[id]);
  const entry = item ? templates.get(item.productId) : undefined;
  const config = item?.config;
  const view = useMemo(() => (config && entry ? interiorViewOf(config, entry) : null), [config, entry]);
  const [drag, setDrag] = useState<{ interior: StorageInterior; resolved: NonNullable<InteriorView['resolved']> } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [frameRef, frameW] = useWidth(320);

  const shown: InteriorView | null = view && drag ? { ...view, interior: drag.interior, resolved: drag.resolved } : view;
  const sel = shown ? validRef(shown.interior, selection?.itemId === id ? { bay: selection.bay, zone: selection.zone } : null) : null;
  const selBay = sel?.bay ?? 0;

  // What the zone's front hides opens in 3D (and closes again with the sheet, `StorageLifecycle`); an edit that changes the door groups re-exposes it.
  const selKey = sel ? zoneKeyOf(sel) : null;
  useEffect(() => {
    if (selKey) useStorageView.getState().exposeZone(id, selKey);
  }, [id, selKey, motion]);
  // Leaving the editor drops the selection of this module.
  useEffect(
    () => () => {
      if (useEditorStore.getState().storageSelection?.itemId === id) useEditorStore.setState({ storageSelection: null });
    },
    [id],
  );

  const select = useCallback(
    (ref: ZoneRef) => {
      if (!item || !config || !view) return;
      useEditorStore.setState({ storageSelection: { itemId: id, bay: ref.bay, zone: ref.zone } });
      const frame = zoneFrameOf(item, config, view, ref);
      if (frame) frameCamera(frame);
    },
    [item, config, view, id],
  );

  if (!item || !config || !entry || !view || !shown) return null;
  const s = () => useEditorStore.getState();

  /** Writes an interior (one undo step; `coalesce` chains stepper presses into one) or shows why not. */
  const write = (edit: InteriorEdit, coalesce = false, after?: ZoneRef | null): boolean => {
    if (!edit.ok) {
      setNotice(refusalText(t, edit.refusal, view));
      return false;
    }
    if (edit.interior === view.interior) return true;
    const r = s().setModuleConfig(id, { interior: edit.interior }, { coalesce });
    setNotice(r.ok ? null : kitchenRefusalText(t, r.refusal));
    if (r.ok && after !== undefined) {
      if (after) s().setStorageSelection({ itemId: id, bay: after.bay, zone: after.zone });
      else s().setStorageSelection(null);
    }
    return r.ok;
  };
  const resolved = view.resolved;

  const actions: ZoneActions | null = sel && resolved
    ? {
        setKind: (k) => write(setKind(view.interior, sel, k, view.ctx)),
        setCount: (n) => write(setCount(view.interior, sel, n, view.ctx), true),
        setFront: (f: StorageZoneFront) => write(setFront(view.interior, sel, f, view.ctx)),
        setHeight: (mm) => write(setZoneHeight(view.interior, resolved, sel, mm)),
        stepHeight: (d) => write(stepZoneHeight(view.interior, resolved, sel, d), true),
        addAbove: () => write(addZoneAbove(view.interior, resolved, sel, view.ctx)),
        remove: () => write(removeZone(view.interior, sel), false, { bay: sel.bay, zone: Math.max(0, sel.zone - 1) }),
        stepWidth: (d) => write(stepBayWidth(view.interior, resolved, sel.bay, d, view.ctx), true),
        addBay: () => write(addBay(view.interior, view.ctx)),
        removeBay: () => write(removeBay(view.interior, sel.bay, view.ctx), false, null),
        splitBay: () => write(splitBay(view.interior, sel.bay, view.ctx)),
        equalize: () => write(equalizeBays(view.interior, view.ctx)),
        copyBay: () => write(copyBayToAll(view.interior, sel.bay)),
        setHinge: (h) => write(setHinge(view.interior, sel.bay, h)),
        preset: (p) => write(applyPreset(view.interior, sel.bay, p, view.ctx)),
      }
    : null;

  // ─── geometry of the elevation ───
  const panelMm = view.ctx.panelMm;
  const envW = config.width * 1000;
  const envH = config.height * 1000;
  const maxH = phone && typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.4) : MAX_H_DESKTOP;
  const fit = Math.min(frameW / envW, maxH / envH);
  const bays = shown.resolved?.bays ?? [];
  const minBayMm = Math.min(...bays.map((b) => (b.x1 - b.x0) / 10), Infinity);
  // Bays narrower than 44 px: widen the drawing and let it scroll sideways (§7.6).
  const sx = phone && Number.isFinite(minBayMm) && minBayMm * fit < 44 ? 44 / minBayMm : fit;
  const sy = fit;
  const drawW = Math.ceil(envW * sx);
  const drawH = Math.ceil(envH * sy);
  const px = (xu: number) => (panelMm + xu / 10) * sx;
  const py = (yu: number) => drawH - (view.plinthMm + panelMm + yu / 10) * sy;
  const boxOf = (bay: number, zone: number) => {
    const b = bays[bay]!;
    const z = b.zones[zone]!;
    return { x: px(b.x0), y: py(z.y1), w: (b.x1 - b.x0) / 10 * sx, h: ((z.y1 - z.y0) / 10) * sy };
  };

  // ─── dragging a divider (desktop) ───
  const compute = (d: Drag, e: { clientX: number; clientY: number }): InteriorEdit | null => {
    const from = d.from;
    if (!from.resolved) return null;
    if (d.kind === 'h') return moveZoneDivider(from.interior, from.resolved, d.bay, d.k, -(e.clientY - d.start.y) / sy, from.ctx, DRAG_SNAP_MM);
    return moveBayDivider(from.interior, from.resolved, d.k, (e.clientX - d.start.x) / sx, from.ctx, DRAG_SNAP_MM);
  };
  const begin = (kind: 'h' | 'v', bay: number, k: number) => (e: React.PointerEvent) => {
    if (phone || e.button > 0) return;
    e.preventDefault();
    // preventDefault keeps the browser from focusing the handle; focus it so Escape during the drag reaches `cancel`, not the sheet.
    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = { kind, bay, k, start: { x: e.clientX, y: e.clientY }, from: view, last: null };
  };
  const move = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const edit = compute(d, e);
    if (!edit) return;
    if (!edit.ok) {
      setNotice(refusalText(t, edit.refusal, view));
      return;
    }
    if (d.last && JSON.stringify(d.last) === JSON.stringify(edit.interior)) return;
    // The move is checked like the commit would be; a refused one keeps the last good draft and says why.
    const r = s().setModuleConfig(id, { interior: edit.interior }, { preview: true });
    if (!r.ok) {
      setNotice(kitchenRefusalText(t, r.refusal));
      return;
    }
    const next = interiorViewOf(config, entry, edit.interior);
    if (!next?.resolved) return;
    d.last = edit.interior;
    setNotice(null);
    setDrag({ interior: edit.interior, resolved: next.resolved });
  };
  const end = (commit: boolean) => () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    setDrag(null);
    if (commit && d.last) write({ ok: true, interior: d.last });
  };

  /** Escape during a drag drops it (and does not close the sheet); otherwise it is the sheet's. */
  const cancel = (e: React.KeyboardEvent) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    end(false)();
  };

  /** Alt + arrow: the divider above the zone (the one below the top zone) by 1 cm; sideways the bay divider right of the bay (left of the last). */
  const nudge = (ref: ZoneRef, key: string): boolean => {
    if (!resolved) return false;
    const up = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0;
    const right = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
    if (up) {
      const count = view.interior.bays[ref.bay]!.zones.length;
      if (count < 2) return false;
      const k = ref.zone < count - 1 ? ref.zone : ref.zone - 1;
      return write(moveZoneDivider(view.interior, resolved, ref.bay, k, up * STEP_MM, view.ctx), true);
    }
    if (right && view.interior.bays.length > 1) {
      const last = ref.bay === view.interior.bays.length - 1;
      return write(moveBayDivider(view.interior, resolved, last ? ref.bay - 1 : ref.bay, right * STEP_MM, view.ctx), true);
    }
    return false;
  };
  const onZoneKey = (ref: ZoneRef) => (e: React.KeyboardEvent) => {
    const arrow = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key] as 'up' | 'down' | 'left' | 'right' | undefined;
    if (arrow) {
      e.preventDefault();
      if (e.altKey) nudge(ref, e.key);
      else select(moveSelection(view.interior, ref, arrow));
      return;
    }
    if ((e.key === '+' || e.key === '=' || e.key === '-' || e.key === '−') && sel && ref.bay === sel.bay && ref.zone === sel.zone) {
      const zone = view.interior.bays[ref.bay]!.zones[ref.zone]!;
      if (zone.n === undefined) return;
      e.preventDefault();
      write(setCount(view.interior, ref, zone.n + (e.key === '+' || e.key === '=' ? 1 : -1), view.ctx), true);
    }
  };
  const onHandleKey = (kind: 'h' | 'v', bay: number, k: number) => (e: React.KeyboardEvent) => {
    if (!resolved || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const sign = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1;
    if (kind === 'h') write(moveZoneDivider(view.interior, resolved, bay, k, sign * STEP_MM, view.ctx), true);
    else write(moveBayDivider(view.interior, resolved, k, sign * STEP_MM, view.ctx), true);
  };

  // ─── front-blocked warnings of this module (static geometry, never the open state) ───
  const blocked = (validation?.issues ?? [])
    .filter((i) => i.code === 'STORAGE_FRONT_BLOCKED' && i.itemIds.includes(id))
    .flatMap((i) => {
      const m = /^b(\d+)z(\d+)$/.exec(String(i.details?.zone ?? ''));
      return m ? [{ key: String(i.details!.zone), bay: Number(m[1]), zone: Number(m[2]) }] : [];
    });
  const blockedKeys = new Set(blocked.map((b) => b.key));
  const stale = !view.resolved ? interiorReasons({ ...config, interior: view.interior }, entry) : [];

  return (
    <div className="space-y-3" data-testid="storage-interior-editor" data-phone={phone ? 'true' : 'false'}>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={cn('h-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)}
          onClick={() => write({ ok: true, interior: defaultInterior(view.ctx) }, false, null)}
          data-testid="storage-reset"
        >
          {t('editor.storage.interior.reset')}
        </button>
      </div>
      <div ref={frameRef} className="overflow-x-auto" data-testid="storage-elevation-frame">
        {shown.resolved ? (
          <div className="relative mx-auto select-none" style={{ width: drawW, height: drawH }} role="group" aria-label={t('editor.storage.interior.elevation')} data-testid="storage-elevation" data-scale={sx.toFixed(4)}>
            <svg width={drawW} height={drawH} viewBox={`0 0 ${drawW} ${drawH}`} aria-hidden="true" focusable="false" className="absolute inset-0 text-ink-950">
              <defs>
                <pattern id={`${id}-hatch`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <line x1="0" y1="0" x2="0" y2="8" stroke="currentColor" strokeWidth="1" opacity="0.25" />
                </pattern>
              </defs>
              <rect x={0} y={0} width={drawW} height={drawH - view.plinthMm * sy} fill="none" stroke="currentColor" strokeWidth={2} />
              {shown.resolved.topBox && (
                <rect x={px(0)} y={py(shown.resolved.topBox[1])} width={px(shown.resolved.bays[shown.resolved.bays.length - 1]!.x1) - px(0)} height={(shown.resolved.topBox[1] - shown.resolved.topBox[0]) / 10 * sy} fill="currentColor" opacity={0.12} />
              )}
              {bays.map((b, bi) =>
                b.zones.map((z, zi) => {
                  const box = boxOf(bi, zi);
                  const on = sel?.bay === bi && sel.zone === zi;
                  return (
                    <g key={z.key} className={blockedKeys.has(z.key) ? 'text-warning-700' : undefined}>
                      <rect x={box.x} y={box.y} width={box.w} height={box.h} className={cn(on ? 'fill-emerald-100' : 'fill-ink-100')} stroke={on ? '#059669' : 'currentColor'} strokeWidth={on ? 3 : blockedKeys.has(z.key) ? 2.5 : 1} />
                      {z.front === 'DOOR' && <rect x={box.x} y={box.y} width={box.w} height={box.h} fill={`url(#${id}-hatch)`} />}
                      {z.front === 'GLASS' && <rect x={box.x} y={box.y} width={box.w} height={box.h} fill="#7dd3fc" opacity={0.3} />}
                      <ZoneGlyph kind={z.kind} n={z.n} x={box.x} y={box.y} w={box.w} h={box.h} />
                      {box.h >= 16 && box.w >= 26 && (
                        <text x={box.x + box.w / 2} y={box.y + box.h - 4} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.8}>
                          {Math.round((z.y1 - z.y0) / 100)}
                        </text>
                      )}
                    </g>
                  );
                }),
              )}
            </svg>
            {bays.map((b, bi) =>
              b.zones.map((z, zi) => {
                const box = boxOf(bi, zi);
                const hit = phone ? hitBox(box, { w: drawW, h: drawH }) : box;
                const on = sel?.bay === bi && sel.zone === zi;
                const cm = Math.round((z.y1 - z.y0) / 100);
                const zoneSpec = shown.interior.bays[bi]!.zones[zi]!;
                return (
                  <button
                    key={z.key}
                    type="button"
                    data-testid={`storage-zone-${z.key}`}
                    aria-pressed={on}
                    aria-label={t(zoneSpec.h === undefined ? 'editor.storage.interior.zoneLabelRest' : 'editor.storage.interior.zoneLabel', {
                      bay: bi + 1,
                      zone: zi + 1,
                      kind: t(`editor.storage.interior.kind.${z.kind}`),
                      front: t(`editor.storage.interior.front.${z.front}`),
                      cm,
                    })}
                    className="absolute rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
                    style={{ left: hit.x, top: hit.y, width: hit.w, height: hit.h, minWidth: phone ? 44 : undefined, minHeight: phone ? 44 : undefined, zIndex: on ? 2 : 1 }}
                    onClick={() => select({ bay: bi, zone: zi })}
                    onKeyDown={onZoneKey({ bay: bi, zone: zi })}
                  />
                );
              }),
            )}
            {!phone &&
              bays.map((b, bi) =>
                b.zones.slice(0, -1).map((z, k) => {
                  const y = py(z.y1) - HANDLE_PX / 2 - (panelMm * sy) / 2;
                  const lower = Math.round((z.y1 - z.y0) / 100);
                  return (
                    <div
                      key={`h-${z.key}`}
                      role="slider"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-valuemin={10}
                      aria-valuemax={300}
                      aria-valuenow={lower}
                      aria-valuetext={`${lower} cm`}
                      aria-label={t('editor.storage.interior.dividerH', { bay: bi + 1, zone: k + 1, next: k + 2 })}
                      title={t('editor.storage.interior.dividerHint')}
                      data-testid={`storage-divider-h-b${bi + 1}-${k + 1}`}
                      className="absolute z-10 cursor-row-resize touch-none rounded-sm hover:bg-emerald-500/30 focus-visible:bg-emerald-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
                      style={{ left: px(b.x0), width: (b.x1 - b.x0) / 10 * sx, top: y, height: HANDLE_PX }}
                      onPointerDown={begin('h', bi, k)}
                      onPointerMove={move}
                      onPointerUp={end(true)}
                      onPointerCancel={end(false)}
                      onKeyDown={(e) => (e.key === 'Escape' ? cancel(e) : onHandleKey('h', bi, k)(e))}
                    />
                  );
                }),
              )}
            {!phone &&
              view.moduleType !== 'STORAGE_CORNER' &&
              bays.slice(0, -1).map((b, bi) => {
                const w = Math.round((b.x1 - b.x0) / 10);
                return (
                  <div
                    key={`v-${bi}`}
                    role="slider"
                    tabIndex={0}
                    aria-orientation="horizontal"
                    aria-valuemin={20}
                    aria-valuemax={150}
                    aria-valuenow={Math.round(w / 10)}
                    aria-valuetext={`${Math.round(w / 10)} cm`}
                    aria-label={t('editor.storage.interior.dividerV', { bay: bi + 1, next: bi + 2 })}
                    title={t('editor.storage.interior.dividerHint')}
                    data-testid={`storage-divider-v-${bi + 1}`}
                    className="absolute z-10 cursor-col-resize touch-none rounded-sm hover:bg-emerald-500/30 focus-visible:bg-emerald-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
                    style={{ left: px(b.x1) + (panelMm * sx) / 2 - HANDLE_PX / 2, width: HANDLE_PX, top: 0, height: drawH - view.plinthMm * sy }}
                    onPointerDown={begin('v', bi, bi)}
                    onPointerMove={move}
                    onPointerUp={end(true)}
                    onPointerCancel={end(false)}
                    onKeyDown={(e) => (e.key === 'Escape' ? cancel(e) : onHandleKey('v', bi, bi)(e))}
                  />
                );
              })}
          </div>
        ) : (
          <div className="rounded-lg border border-warning-200 p-3 text-[13px] text-warning-700" data-testid="storage-interior-stale">
            <p>{t('editor.storage.interior.stale')}</p>
            {stale.length > 0 && <p className="mt-1">{stale.map((r) => t(`editor.storage.interior.reason.${r}`, { defaultValue: r })).join(' ')}</p>}
          </div>
        )}
      </div>
      <p className="min-h-5 text-[13px] text-warning-700" role="status" aria-live="polite" data-testid="storage-interior-notice">
        {notice}
      </p>
      {blocked.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[13px] text-warning-700" data-testid="storage-front-blocked">
          {blocked.map((b) => (
            <li key={b.key}>{t('editor.storage.interior.blocked', { bay: b.bay, zone: b.zone })}</li>
          ))}
        </ul>
      )}
      {shown.resolved && sel && actions ? (
        <>
          <StorageZonePanel view={shown} sel={sel} actions={actions} />
          <StorageBayPanel view={shown} bay={selBay} actions={actions} />
        </>
      ) : shown.resolved ? (
        <p className="text-[13px] text-ink-700" data-testid="storage-select-hint">{t('editor.storage.interior.selectHint')}</p>
      ) : null}
    </div>
  );
}
