/**
 * CV3-09 §7.6 (09i) / CV3-09m (09m2) — the interior editor: a to-scale 2D front elevation of the bölüm (sütuns as columns, zones as cells
 * with an icon, a label in words and their height in cm, doors hatched, the top box as a band) from `resolveStorageInteriorOf`, the zone
 * toolbar under it and the ready layouts as picture cards.
 *
 * Scope: one bölüm (`scope="one"`), or "Tümü" (`scope="all"`): the elevation shows the first bölüm and every edit goes to all the bölüm of
 * the run that take it (`setRunInterior`; one undo step; the others are skipped, counted and announced). Divider drags need every
 * compatible bölüm to be alike; else the handles are not drawn and the hint says to pick one bölüm.
 *
 * Desktop: click or arrow a zone to select it (the 3D view opens what uncovers it and the camera frames it), drag a divider (snaps to
 * 1 cm, stops at the bounds; every move is checked with `setModuleConfig(..., { preview: true })`, the release commits ONE undo step),
 * `Alt` + arrows move a divider by 1 cm, `+` / `−` change the count. Phone (< 768 px): no dragging; the toolbar's 44 px steppers change
 * heights and widths, and a zone drawn smaller than 44 px gets an enlarged invisible hit box. The hint, the elevation and the notice go to
 * `pinTo` (the editor's sticky block) so the picture never scrolls away while the toolbar below is used. An engine refusal is shown
 * inline in the words of its reason, never clamped silently.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { StorageInterior, StorageZoneFront } from '@keyif/scene-schema';
import { ChevronDown } from 'lucide-react';
import { configuredItemProblem } from '@keyif/scene-engine';
import { useMediaQuery } from '../lib/useMediaQuery';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText } from './kitchen';
import { PRESS } from './KitchenControls';
import { frameCamera } from './kitchenCamera';
import { StorageEditorPresets } from './StorageEditorPresets';
import { withPreset } from './storage';
import { ZoneGlyph } from './StorageZoneGlyph';
import { StorageZonePanel, type ZoneActions } from './StorageZonePanel';
import { useStorageView } from './storageView.store';
import {
  DRAG_SNAP_MM,
  allAlike,
  bayName,
  compatibleMembers,
  applyPresetToAll,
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

export { ZoneGlyph };

/**
 * The text inside a zone cell, lines top to bottom. Always the kind and the size with its unit when the cell takes it ("Raf ×1 · 36 cm", "Askı · 152 cm"),
 * on one line, or on two ("Çekmece ×3" / "36 cm") when the cell is narrow but tall; a cell too narrow for the words keeps the size with its unit ("36 cm"),
 * and the zone's glyph (drawn in the cell) says the kind. A sliver too small for any of it has no text (its accessible name still says all).
 * About 5.6 px a character at 11 px.
 */
export function cellText(t: TFunction, kind: string, n: number | undefined, cm: number, w: number, h: number): string[] | null {
  const size = t('editor.storage.interior.cm', { cm });
  const fits = (text: string) => text.length * 5.6 <= w - 6;
  if (h < 16 || w < 26) return null;
  const name = n === undefined || kind === 'HANG' ? t(`editor.storage.interior.kind.${kind}`) : t('editor.storage.interior.cell.count', { kind: t(`editor.storage.interior.kind.${kind}`), n });
  if (h >= 28) {
    const one = t('editor.storage.interior.zoneTitleWords', { kind: name, cm });
    if (fits(one)) return [one];
    if (h >= 44 && fits(name) && fits(size)) return [name, size];
  }
  return fits(size) ? [size] : null;
}

export interface StorageInteriorEditorProps {
  /** The bölüm drawn and edited (with `scope="all"`: the first bölüm of the run). */
  id: string;
  scope?: 'one' | 'all';
  /** Needed with `scope="all"`. */
  runId?: string;
  /** The 1-based number of the bölüm in its run (the "Sadece 2. bölüm" label). */
  sectionNo?: number;
  /** Where the hint, the elevation and the notice go (the editor's sticky block); inline when absent. */
  pinTo?: HTMLElement | null;
  /** Spoken (a polite live region of the editor) after an edit: where it was applied and what was skipped. */
  onAnnounce?: (text: string) => void;
}

export function StorageInteriorEditor({ id, scope = 'one', runId, sectionNo = 1, pinTo, onAnnounce }: StorageInteriorEditorProps) {
  const { t, i18n } = useTranslation();
  const all = scope === 'all' && !!runId;
  const phone = useMediaQuery('(max-width: 767px)');
  const item = useEditorStore((s) => s.scene?.items.find((i) => i.id === id));
  const templates = useEditorStore((s) => s.templates);
  const validation = useEditorStore((s) => s.validation);
  const selection = useEditorStore((s) => s.storageSelection);
  const motion = useStorageView((s) => s.motion[id]);
  const runItems = useEditorStore((s) => (all ? s.scene?.items : undefined));
  const entry = item ? templates.get(item.productId) : undefined;
  const config = item?.config;
  const view = useMemo(() => (config && entry ? interiorViewOf(config, entry) : null), [config, entry]);
  // "Tümü": a divider drag is one move for every compatible bölüm only when they are all alike (same interior and size).
  const alike = useMemo(() => {
    if (!all || !runItems) return true;
    const members = runItems.filter((i) => i.runId === runId && i.slot === undefined);
    const views = compatibleMembers(members, templates, id).compatible.flatMap((cid) => {
      const it = members.find((m) => m.id === cid)!;
      const v = it.config && templates.get(it.productId) ? interiorViewOf(it.config, templates.get(it.productId)!) : null;
      return v ? [{ interior: v.interior, width: it.config!.width, height: it.config!.height }] : [];
    });
    return allAlike(views);
  }, [all, runItems, runId, templates, id]);
  const [drag, setDrag] = useState<{ interior: StorageInterior; resolved: NonNullable<InteriorView['resolved']> } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [frameRef, frameW] = useWidth(320);

  const shown: InteriorView | null = view && drag ? { ...view, interior: drag.interior, resolved: drag.resolved } : view;
  const sel = shown ? validRef(shown.interior, selection?.itemId === id ? { bay: selection.bay, zone: selection.zone } : null) : null;

  // What the zone's front hides opens in 3D (and closes again with the sheet, `StorageLifecycle`); an edit that changes the door groups re-exposes it.
  const selKey = sel ? zoneKeyOf(sel) : null;
  useEffect(() => {
    if (selKey) useStorageView.getState().exposeZone(id, selKey);
  }, [id, selKey, motion]);
  // Leaving the editor drops the selection of this module.
  useEffect(
    () => () => {
      if (useEditorStore.getState().storageSelection?.itemId === id) useEditorStore.setState({ storageSelection: null });
      // What selecting a zone opened in 3D closes with it (the module sheet used to do this when it closed).
      useStorageView.getState().closeAuto();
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

  /** The result of a run-wide edit as a notice and an announcement. */
  const reportRun = (r: ReturnType<ReturnType<typeof s>['setRunInterior']>): boolean => {
    if (!r.ok) {
      setNotice(kitchenRefusalText(t, r.refusal));
      return false;
    }
    const skipped = r.interiorSkipped ?? 0;
    setNotice(skipped ? t('editor.storage.editor.skipped', { count: skipped }) : null);
    if (r.changed) onAnnounce?.(skipped ? t('editor.storage.editor.appliedSkipped', { applied: r.interiorApplied ?? 0, skipped }) : t('editor.storage.editor.appliedAll'));
    return true;
  };

  /**
   * Writes an interior edit (one undo step; `coalesce` chains stepper presses into one) or shows why not. `edit` is a function of a bölüm's
   * view, so "Tümü" runs it on each one (`setRunInterior`, only the bölüm of the shown one's shape unless `anyShape`); one bölüm writes
   * its result. The shown bölüm's own refusal is shown as it is, whatever the scope.
   */
  const write = (edit: (v: InteriorView) => InteriorEdit, coalesce = false, after?: ZoneRef | null, anyShape = false): boolean => {
    const first = edit(view);
    if (!first.ok) {
      setNotice(refusalText(t, first.refusal, view));
      return false;
    }
    const finish = (ok: boolean) => {
      if (ok && after !== undefined) {
        if (after) s().setStorageSelection({ itemId: id, bay: after.bay, zone: after.zone });
        else s().setStorageSelection(null);
      }
      return ok;
    };
    if (all) return finish(reportRun(s().setRunInterior(runId!, edit, { ...(anyShape ? {} : { reference: id }), coalesce })));
    if (first.interior === view.interior) return true;
    const r = s().setModuleConfig(id, { interior: first.interior }, { coalesce });
    setNotice(r.ok ? null : kitchenRefusalText(t, r.refusal));
    if (r.ok && onAnnounce) onAnnounce(t('editor.storage.editor.appliedOne', { n: sectionNo }));
    return finish(r.ok);
  };
  const resolved = view.resolved;
  const needs = (v: InteriorView, f: (r: NonNullable<InteriorView['resolved']>) => InteriorEdit): InteriorEdit => (v.resolved ? f(v.resolved) : { ok: false, refusal: 'nothing' });

  const actions: ZoneActions | null = sel && resolved
    ? {
        setKind: (k) => write((v) => setKind(v.interior, sel, k, v.ctx)),
        setCount: (c) => write((v) => setCount(v.interior, sel, c, v.ctx), true),
        setFront: (f: StorageZoneFront) => write((v) => setFront(v.interior, sel, f, v.ctx)),
        setHeight: (mm) => write((v) => needs(v, (r) => setZoneHeight(v.interior, r, sel, mm))),
        stepHeight: (d) => write((v) => needs(v, (r) => stepZoneHeight(v.interior, r, sel, d)), true),
        addAbove: () => write((v) => needs(v, (r) => addZoneAbove(v.interior, r, sel, v.ctx))),
        remove: () => write((v) => removeZone(v.interior, sel), false, { bay: sel.bay, zone: Math.max(0, sel.zone - 1) }),
        stepWidth: (d) => write((v) => needs(v, (r) => stepBayWidth(v.interior, r, sel.bay, d, v.ctx)), true),
        addBay: () => write((v) => addBay(v.interior, v.ctx)),
        removeBay: () => write((v) => removeBay(v.interior, sel.bay, v.ctx), false, null),
        splitBay: () => write((v) => splitBay(v.interior, sel.bay, v.ctx)),
        equalize: () => write((v) => equalizeBays(v.interior, v.ctx)),
        copyBay: () => write((v) => copyBayToAll(v.interior, sel.bay)),
        setHinge: (h) => write((v) => setHinge(v.interior, sel.bay, h)),
        preset: (p) => write((v) => applyPreset(v.interior, sel.bay, p, v.ctx)),
      }
    : null;

  // ─── geometry of the elevation ───
  const panelMm = view.ctx.panelMm;
  const envW = config.width * 1000;
  const envH = config.height * 1000;
  // A phone: the picture stays pinned above the toolbar, so it takes about 30 % of the screen (never more than 40 %, §5.2).
  const maxH = typeof window === 'undefined' ? MAX_H_DESKTOP : phone ? Math.round(window.innerHeight * 0.3) : Math.min(MAX_H_DESKTOP, Math.round(window.innerHeight * 0.36));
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
    if (commit && d.last) {
      const draft = d.last;
      write(() => ({ ok: true, interior: draft }));
    }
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
      return write((v) => needs(v, (r) => moveZoneDivider(v.interior, r, ref.bay, k, up * STEP_MM, v.ctx)), true);
    }
    if (right && view.interior.bays.length > 1) {
      const last = ref.bay === view.interior.bays.length - 1;
      return write((v) => needs(v, (r) => moveBayDivider(v.interior, r, last ? ref.bay - 1 : ref.bay, right * STEP_MM, v.ctx)), true);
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
      const delta = e.key === '+' || e.key === '=' ? 1 : -1;
      write((v) => setCount(v.interior, ref, zone.n! + delta, v.ctx), true);
    }
  };
  const onHandleKey = (kind: 'h' | 'v', bay: number, k: number) => (e: React.KeyboardEvent) => {
    if (!resolved || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const sign = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1;
    if (kind === 'h') write((v) => needs(v, (r) => moveZoneDivider(v.interior, r, bay, k, sign * STEP_MM, v.ctx)), true);
    else write((v) => needs(v, (r) => moveBayDivider(v.interior, r, k, sign * STEP_MM, v.ctx)), true);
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

  const canDrag = !phone && alike;
  const presetNode = shown.resolved ? (
    <StorageEditorPresets
      view={shown}
      config={config}
      entry={entry}
      all={all}
      onApply={(p) => write((v) => applyPresetToAll(v.interior, p, v.ctx), false, null, true)}
      accepts={(interior) => !configuredItemProblem({ productId: item.productId, config: { ...config, interior } }, templates)}
      withTopBox={(p) => withPreset(templates, item.productId, config, p)}
      onApplyWithBox={(p) => {
        const r = s().setRunPresetWithTopBox(item.runId ?? runId ?? '', p, all ? undefined : id);
        if (!r.ok) setNotice(kitchenRefusalText(t, r.refusal));
        else reportRun(r);
      }}
      onReset={() => write((v) => ({ ok: true, interior: defaultInterior(v.ctx) }), false, null, true)}
    />
  ) : (
    <button type="button" className={cn('h-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium', PRESS)} onClick={() => write((v) => ({ ok: true, interior: defaultInterior(v.ctx) }), false, null, true)} data-testid="storage-reset">
      {t('editor.storage.interior.reset')}
    </button>
  );
  const pinned: ReactNode = (
    <div data-testid="storage-pinned">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-ink-950" data-testid="storage-scope-hint">
          {all ? t('editor.storage.editor.allHint') : t('editor.storage.editor.oneHint', { n: sectionNo })}
        </p>
        {/* A phone: the ready layouts sit under the pinned picture, below the fold; this link brings them to the top of the scrolling part. */}
        {phone && shown.resolved && !sel && (
          <button
            type="button"
            data-testid="storage-presets-jump"
            onClick={() => document.getElementById('storage-editor-presets')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })}
            className={cn('-my-1.5 inline-flex h-11 shrink-0 items-center gap-1 rounded-full px-3 text-[13px] font-semibold text-emerald-700', PRESS)}
          >
            {t('editor.storage.interior.presets.title')}
            <ChevronDown className="size-4" aria-hidden />
          </button>
        )}
      </div>
      {shown.resolved && !sel && (
        <p className="mb-1.5 text-[13px] text-ink-700" data-testid="storage-select-hint">
          {t('editor.storage.interior.selectHint')}
        </p>
      )}
      {!phone && all && !alike && shown.resolved && (
        <p className="mb-1.5 text-xs text-ink-700" data-testid="storage-drag-hint">
          {t('editor.storage.editor.dragNeedsOne')}
        </p>
      )}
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
                      {(() => {
                        const label = cellText(t, z.kind, z.n, Math.round((z.y1 - z.y0) / 100), box.w, box.h);
                        return label ? (
                          <text x={box.x + box.w / 2} y={box.y + box.h - 5} textAnchor="middle" fontSize={11} fontWeight={500} fill="currentColor" stroke="#fff" strokeWidth={3} paintOrder="stroke" opacity={0.9} data-testid={`storage-cell-label-${z.key}`}>
                            {label.map((line, li) => (
                              <tspan key={li} x={box.x + box.w / 2} dy={li === 0 ? (label.length - 1) * -13 : 13}>
                                {line}
                              </tspan>
                            ))}
                          </text>
                        ) : null;
                      })()}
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
                      bay: bayName(t, bi, bays.length),
                      kind: t(`editor.storage.interior.kind.${z.kind}`).toLocaleLowerCase(i18n.language),
                      front: t(`editor.storage.interior.front.${z.front}`).toLocaleLowerCase(i18n.language),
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
            {canDrag &&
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
            {canDrag &&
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
    </div>
  );

  return (
    <div className="space-y-3" data-testid="storage-interior-editor" data-phone={phone ? 'true' : 'false'} data-scope={all ? 'all' : 'one'}>
      {pinTo ? createPortal(pinned, pinTo) : pinned}
      {shown.resolved && sel && actions && <StorageZonePanel view={shown} sel={sel} actions={actions} />}
      {presetNode}
    </div>
  );
}
