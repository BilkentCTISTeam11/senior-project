import {
  outlineCentroid,
  placementNormaliseAngle,
  placementSnapRadius,
  snapUnit,
  translatePose,
  unitOverlapMarks,
  unitTurn,
  type MultiPoly2,
  type PlacementDraft,
  type PlacementPose,
  type UnitSnapLine,
  type UnitSnapState,
  type UnitSnapUnit,
} from '@keyif/scene-engine';
import { useQueryClient } from '@tanstack/react-query';
import { Redo2, RotateCcw, RotateCw, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { api } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { Chip } from '../components/ui/Chip';
import { toErrorText } from '../lib/errorText';
import { homeKey, type HomeDetail } from '../rooms/homes.api';
import { ringPath } from './BuildingPlan';
import { batchUnitIds, buildingKey, useFootprints, useSavePlacements, type BuildingDetail, type BuildingDetailUnit, type BuildingLevel } from './buildings.api';
import { radToDeg } from './footprint';
import {
  clientToPlan,
  createLayoutState,
  draftClear,
  draftPose,
  dropLayoutUnits,
  effectivePose,
  layoutCanRedo,
  layoutCanUndo,
  layoutCommit,
  layoutItems,
  layoutRedo,
  layoutUndo,
  layoutView,
  placedRings,
  planScale,
  startPose,
  syncLayout,
  unitOutlinesByLevel,
  type View,
} from './layoutDraft';
import { NorthArrow } from './NorthArrow';
import { northToDegrees } from './northAngle';
import { defaultUnitRotation } from './unitPlacement';

/**
 * R3-7 (docs/tasks/mobile/P3-8a-building-model.md, Rev 3): the layout mode of a building ("Yerleştir"). One building level at a time:
 * every placed unit's footprint is drawn in the building frame; a unit is dragged (snapping to its neighbours across the party band,
 * `snapUnit`), turned about its pivot (`unitTurn`), nudged, placed from the tray or taken back off the plan; overlaps are marked
 * (`unitOverlapMarks`, a warning that never blocks); one history step per gesture (`layoutDraft.ts`); one batch save of the changed
 * units only (`PATCH /buildings/:id/placements`). The geometry is the engine's, the draft and body are `layoutDraft.ts`'s.
 */

const TAP_PX = 4; // a pointer that moves less than this between down and up is a tap (selects), not a drag
const NUDGE = 0.01;
const NUDGE_BIG = 0.1;
const DEG = Math.PI / 180;

interface LevelUnit {
  unit: BuildingDetailUnit;
  outline: MultiPoly2;
  pose: PlacementPose;
}
interface Drag {
  id: string;
  pointerId: number | undefined;
  /** Pointer and pose at the start (building frame / pixels). */
  start: [number, number];
  startClient: [number, number];
  startPose: PlacementPose;
  outline: MultiPoly2;
  others: UnitSnapUnit[];
  /** Frozen for the whole gesture: bounds that follow the dragged unit would move the frame under the pointer. */
  view: View;
  state: UnitSnapState | null;
  moved: boolean;
  last: PlacementPose;
}
type Problem = { kind: 'noOutline' | 'homeFailed'; name: string };
type Notice = { kind: 'UNIT_CHANGED' | 'NOT_FOUND'; names: string };

/** The history's clock (nudge coalescing); a function of its own so a test can steer `Date.now`. */
const clock = (): number => Date.now();
const num = (v: number) => Number(v.toFixed(6));
const asMulti = (outline: unknown): MultiPoly2 => outline as MultiPoly2;
/** The units with one of them (the dragged one) at another pose. */
const withPose = (list: LevelUnit[], at: { id: string; pose: PlacementPose } | null): LevelUnit[] => (at ? list.map((l) => (l.unit.homeId === at.id ? { ...l, pose: at.pose } : l)) : list);

export function BuildingLayout({ buildingId, levels, units, northAngle, active = true }: {
  buildingId: string;
  levels: BuildingLevel[];
  units: BuildingDetailUnit[];
  northAngle: number | null;
  /** The tab is selected. The component stays mounted (hidden) while another tab shows, so a draft survives a tab switch. */
  active?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const sorted = useMemo(() => [...levels].sort((a, b) => a.sortOrder - b.sortOrder), [levels]);
  const [picked, setPicked] = useState<string | undefined>();
  const levelId = sorted.some((l) => l.id === picked) ? picked : sorted[0]?.id; // a deleted level falls back to the lowest
  const footprints = useFootprints(buildingId, levelId);

  const [session, setSession] = useState(() => createLayoutState(units));
  const [syncedUnits, setSyncedUnits] = useState(units);
  if (syncedUnits !== units) { // a refetch: stored placements move on, entries of vanished units go, entries of live ones keep their base
    setSyncedUnits(units);
    setSession((s) => syncLayout(s, units));
  }
  const draft = session.history.present;
  const items = useMemo(() => layoutItems(units, draft, session.bases), [units, draft, session.bases]);
  const dirty = items.length > 0;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [live, setLive] = useState<{ id: string; pose: PlacementPose; snaps: UnitSnapLine[] } | null>(null);
  const [frozen, setFrozen] = useState<View | null>(null);
  const [local, setLocal] = useState<ReadonlyMap<string, MultiPoly2>>(new Map()); // `${homeId}|${buildingLevelId}` -> outline, for units placed from the tray
  const [placingIds, setPlacingIds] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<Problem>();
  const [notice, setNotice] = useState<Notice>();
  const [error, setError] = useState<unknown>();
  const dragRef = useRef<Drag | null>(null);
  const placingRef = useRef(new Set<string>()); // set synchronously: a second click can arrive before the state has rendered
  const savingRef = useRef(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const save = useSavePlacements(buildingId);

  const serverOutlines = useMemo(() => {
    const map = new Map<string, MultiPoly2>();
    const data = footprints.data;
    if (data && data.levelId === levelId) for (const f of data.units) map.set(f.homeId, asMulti(f.outline));
    return map;
  }, [footprints.data, levelId]);

  const labelOf = (homeId: string) => {
    const u = units.find((x) => x.homeId === homeId);
    return u ? u.unitNo || u.name || homeId.slice(0, 6) : homeId.slice(0, 6);
  };
  const mappedHere = (u: BuildingDetailUnit) => levelId !== undefined && u.mappings.some((m) => m.buildingLevelId === levelId);

  /** The units drawn on this level, with the pose they have now (the draft over the stored placement, the dragged one at its live pose). */
  const resting = useMemo<LevelUnit[]>(() => {
    const out: LevelUnit[] = [];
    for (const unit of units) {
      if (unit.removed || levelId === undefined || !unit.mappings.some((m) => m.buildingLevelId === levelId)) continue;
      const pose = effectivePose(unit, draft);
      const outline = serverOutlines.get(unit.homeId) ?? local.get(`${unit.homeId}|${levelId}`);
      if (pose && outline && outline.length > 0) out.push({ unit, outline, pose });
    }
    return out;
  }, [units, draft, serverOutlines, local, levelId]);
  const levelUnits = useMemo(() => withPose(resting, live), [resting, live]);
  const tray = units.filter((u) => !u.removed && mappedHere(u) && effectivePose(u, draft) === null);
  const selected = levelUnits.find((l) => l.unit.homeId === selectedId) ?? null;

  const view = frozen ?? layoutView(levelUnits);
  // The overlap marks are the costly part of a drag: during a gesture they follow the pose of the last animation frame (see `scheduleMarks`),
  // not every pointer move; when the gesture ends they are computed once from the final state.
  const [frameLive, setFrameLive] = useState<{ id: string; pose: PlacementPose } | null>(null);
  const markUnits = useMemo(() => withPose(resting, frameLive), [resting, frameLive]);
  const marks = useMemo(() => unitOverlapMarks(markUnits.map((l) => ({ id: l.unit.homeId, outline: l.outline, pose: l.pose }))), [markUnits]);
  const frameRef = useRef<number | undefined>(undefined);
  const scheduleMarks = () => {
    if (frameRef.current !== undefined) return; // a frame is pending already: it reads the newest pose when it runs
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = undefined;
      const d = dragRef.current;
      if (d) setFrameLive({ id: d.id, pose: d.last });
    });
  };
  const cancelMarks = () => {
    if (frameRef.current !== undefined) window.cancelAnimationFrame(frameRef.current);
    frameRef.current = undefined;
  };
  useEffect(() => cancelMarks, []); // a frame still pending at unmount is cancelled (cancelMarks only touches a ref)

  // ───────── history ─────────
  // While a save is in flight the layout is inert: its answer replaces the draft, so an edit made meanwhile would vanish unnoticed.
  const commit = (make: (d: PlacementDraft) => PlacementDraft, nudge = false) => {
    if (savingRef.current) return;
    const at = clock();
    setSession((s) => layoutCommit(s, units, make(s.history.present), { at, nudge }));
  };
  const undo = () => { if (!savingRef.current) setSession((s) => layoutUndo(s, units)); };
  const redo = () => { if (!savingRef.current) setSession((s) => layoutRedo(s, units)); };

  // ───────── leaving ─────────
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const stayRef = useRef<HTMLButtonElement>(null);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (!blocked) return;
    stayRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') blocker.reset(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [blocked, blocker]);

  // ───────── pointer ─────────
  const rectOf = () => svgRef.current?.getBoundingClientRect();
  /** Client pixels -> building frame: the SVG's own `getScreenCTM().inverse()` when it has one (exact whatever the CSS does to the box), else the box maths of `clientToPlan`. */
  const pointerToPlan = (clientX: number, clientY: number, v: View): [number, number] | null => {
    const ctm = svgRef.current?.getScreenCTM?.();
    if (ctm) {
      const m = ctm.inverse();
      const x = m.a * clientX + m.c * clientY + m.e;
      const y = m.b * clientX + m.d * clientY + m.f;
      if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
    }
    const rect = rectOf();
    return rect ? clientToPlan(rect, v, clientX, clientY) : null;
  };
  const toPlan = (e: { clientX: number; clientY: number }, v: View) => pointerToPlan(e.clientX, e.clientY, v);
  const onUnitDown = (e: PointerEvent<SVGGElement>, item: LevelUnit) => {
    if (e.button !== 0) return; // the primary button only
    if (dragRef.current && e.isPrimary === false) return; // a second finger does not take the gesture over
    // (a new primary press while a gesture is still recorded means its release never arrived: the new press starts afresh)
    setSelectedId(item.unit.homeId);
    e.currentTarget.focus({ preventScroll: true }); // the pointerdown default is prevented below, which would otherwise keep the keys (arrows, [ ]) from reaching the unit
    if (savingRef.current) return;
    const start = toPlan(e, view);
    if (!start) return;
    dragRef.current = {
      id: item.unit.homeId,
      pointerId: typeof e.pointerId === 'number' ? e.pointerId : undefined,
      start,
      startClient: [e.clientX, e.clientY],
      startPose: item.pose,
      outline: item.outline,
      others: levelUnits.filter((o) => o.unit.homeId !== item.unit.homeId).map((o) => ({ id: o.unit.homeId, outline: o.outline, pose: o.pose })),
      view,
      state: null,
      moved: false,
      last: item.pose,
    };
    setFrozen(view);
    if (typeof e.pointerId === 'number') { try { svgRef.current?.setPointerCapture?.(e.pointerId); } catch { /* the pointer is gone */ } }
    e.preventDefault();
  };
  const ownsPointer = (d: Drag, e: PointerEvent) => d.pointerId === undefined || typeof e.pointerId !== 'number' || d.pointerId === e.pointerId;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || !ownsPointer(d, e)) return;
    if (!d.moved && Math.hypot(e.clientX - d.startClient[0], e.clientY - d.startClient[1]) < TAP_PX) return;
    const rect = rectOf();
    const p = pointerToPlan(e.clientX, e.clientY, d.view);
    if (!rect || !p) return;
    d.moved = true;
    const raw = translatePose(d.startPose, p[0] - d.start[0], p[1] - d.start[1]);
    const result = snapUnit(
      { id: d.id, outline: d.outline, start: d.startPose, pose: raw, others: d.others },
      { radius: placementSnapRadius(planScale(rect, d.view)), enabled: snapOn && !e.altKey, previous: d.state },
    );
    d.state = result.state;
    d.last = result.pose;
    setLive({ id: d.id, pose: result.pose, snaps: result.snaps });
    scheduleMarks();
  };
  const endDrag = (e: PointerEvent<SVGSVGElement>, apply: boolean) => {
    const d = dragRef.current;
    if (!d || !ownsPointer(d, e)) return;
    dragRef.current = null;
    cancelMarks();
    setFrameLive(null);
    setFrozen(null);
    setLive(null);
    if (apply && d.moved) commit((cur) => draftPose(cur, d.id, d.last));
  };

  // ───────── actions on the selected unit ─────────
  const nudge = (dx: number, dz: number) => {
    if (!selected) return;
    commit((d) => draftPose(d, selected.unit.homeId, translatePose(selected.pose, dx, dz)), true);
  };
  const turn = (delta: number) => {
    if (!selected) return;
    commit((d) => draftPose(d, selected.unit.homeId, unitTurn(selected.pose, selected.outline, delta)), Math.abs(delta) < 5 * DEG); // 1 degree turns coalesce, 90 does not
  };
  const unplace = () => {
    if (!selected || savingRef.current) return;
    commit((d) => draftClear(d, selected.unit));
    setSelectedId(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (mod && (key === 'z' || key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && (key === 'y' || key === 'Y')) { e.preventDefault(); redo(); return; }
    if (!selected || !svgRef.current?.contains(e.target as Node)) return;
    const step = e.shiftKey ? NUDGE_BIG : NUDGE;
    const big = e.shiftKey || key === '{' || key === '}';
    // The brackets are checked by `e.key` before the modifier guard: on a Turkish keyboard [ ] { } are typed with AltGr (Ctrl+Alt on Windows,
    // Option on a Mac), so any layout works. Cmd+[ is the browser's "back" and stays out.
    if (!e.metaKey && (key === '[' || key === '{' || key === ']' || key === '}')) {
      turn((key === '[' || key === '{' ? -1 : 1) * (big ? 90 : 1) * DEG);
      e.preventDefault();
      return;
    }
    if (mod || e.altKey) return;
    if (key === 'ArrowLeft') nudge(-step, 0);
    else if (key === 'ArrowRight') nudge(step, 0);
    else if (key === 'ArrowUp') nudge(0, -step);
    else if (key === 'ArrowDown') nudge(0, step);
    else return;
    e.preventDefault(); // arrows must not scroll the page
  };

  // ───────── place from the tray ─────────
  const place = async (unit: BuildingDetailUnit) => {
    if (levelId === undefined || savingRef.current || placingRef.current.has(unit.homeId)) return;
    placingRef.current.add(unit.homeId);
    setPlacingIds(new Set(placingRef.current));
    setProblem(undefined);
    try {
      const home = await queryClient.fetchQuery({ queryKey: homeKey(unit.homeId), queryFn: () => api<HomeDetail>(`/homes/${unit.homeId}`), staleTime: 60_000 });
      const outlines = unitOutlinesByLevel(home, unit.mappings);
      const outline = outlines.get(levelId);
      if (!outline || outline.length === 0) {
        setProblem({ kind: 'noOutline', name: labelOf(unit.homeId) });
        return;
      }
      const pose = startPose(outline, defaultUnitRotation(home), levelUnits.map((l) => ({ outline: l.outline, pose: l.pose })));
      setLocal((prev) => new Map([...prev, ...[...outlines].map(([lid, o]) => [`${unit.homeId}|${lid}`, o] as const)]));
      commit((d) => draftPose(d, unit.homeId, pose));
      setSelectedId(unit.homeId);
    } catch {
      setProblem({ kind: 'homeFailed', name: labelOf(unit.homeId) });
    } finally {
      placingRef.current.delete(unit.homeId);
      setPlacingIds(new Set(placingRef.current));
    }
  };

  // ───────── save ─────────
  const onSave = async () => {
    if (savingRef.current || items.length === 0) return;
    savingRef.current = true;
    setNotice(undefined);
    setError(undefined);
    try {
      await save.mutateAsync({ units: items });
      // the answer is in the cache (and refetched): the draft is the stored state now
      setSession(createLayoutState(queryClient.getQueryData<BuildingDetail>(buildingKey(buildingId))?.units ?? units));
    } catch (e) {
      const named = batchUnitIds(e);
      if (named) { // the mutation already refetched: those units show the server's state; the other drafts stay
        setSession((s) => dropLayoutUnits(s, units, named.homeIds));
        setNotice({ kind: named.code, names: named.homeIds.map(labelOf).join(', ') });
      } else {
        setError(e);
      }
    } finally {
      savingRef.current = false;
    }
  };

  const pose = selected?.pose;
  const fontSize = Math.max(view.width, view.height) / 40;
  const placingAny = placingIds.size > 0;
  const busy = save.isPending; // inert while saving (see `commit`)
  const lng = i18n.resolvedLanguage ?? 'tr';
  const areaFormat = new Intl.NumberFormat(lng, { maximumFractionDigits: 2 });
  const arrowRadius = view.width / 22;
  const poseText = (p: PlacementPose) => ({ x: num(p.x), z: num(p.z), rot: num(radToDeg(placementNormaliseAngle(p.rotationY))) });
  const level = sorted.find((l) => l.id === levelId);
  const selectedRings = selected ? placedRings(selected.outline, selected.pose) : [];
  const selectedAt = selected ? outlineCentroid(selectedRings) : null;
  const tone = 'rounded-lg border border-ink-200 bg-white';

  return (
    <>
      <Card className="space-y-3 p-4" role="tabpanel" id="building-panel-layout" aria-labelledby="building-tab-layout" hidden={!active} onKeyDown={onKeyDown}>
        <SectionLabel>{t('buildings.layout.title')}</SectionLabel>
        {sorted.length === 0 ? (
          <p className="text-sm text-ink-500">{t('buildings.plan.noLevels')}</p>
        ) : (
          <>
            <p className="text-sm text-ink-700">{t('buildings.layout.hint')}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('buildings.layout.levels')}>
              {sorted.map((l) => (
                <Chip key={l.id} active={l.id === levelId} onClick={() => { setPicked(l.id); setSelectedId(null); }}>{l.name}</Chip>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label={t('buildings.layout.title')}>
              <Button type="button" size="sm" variant="secondary" disabled={busy || !layoutCanUndo(session)} onClick={undo} data-testid="layout-undo">
                <Undo2 className="size-4" aria-hidden />{t('buildings.layout.undo')}
              </Button>
              <Button type="button" size="sm" variant="secondary" disabled={busy || !layoutCanRedo(session)} onClick={redo} data-testid="layout-redo">
                <Redo2 className="size-4" aria-hidden />{t('buildings.layout.redo')}
              </Button>
              <Checkbox checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} data-testid="layout-snap" className="items-center">{t('buildings.layout.snap')}</Checkbox>
              <span className="ml-auto text-sm text-ink-700" data-testid="layout-changed" aria-live="polite">
                {items.length === 0 ? t('buildings.layout.unchanged') : t('buildings.layout.changed', { count: items.length })}
              </span>
              <Button type="button" size="sm" variant="ghost" disabled={busy || Object.keys(draft).length === 0} onClick={() => commit(() => ({}))} data-testid="layout-discard">{t('buildings.layout.discard')}</Button>
              <Button type="button" size="sm" disabled={items.length === 0} loading={save.isPending} onClick={() => void onSave()} data-testid="layout-save">{t('common.save')}</Button>
            </div>
            <p className="text-xs text-ink-500">{t('buildings.layout.snapHint')}</p>
            {notice && <Alert tone="warning"><span data-testid="layout-notice">{t(notice.kind === 'UNIT_CHANGED' ? 'buildings.layout.conflict' : 'buildings.layout.gone', { names: notice.names })}</span></Alert>}
            {problem && <Alert tone="danger"><span data-testid="layout-error">{t(problem.kind === 'noOutline' ? 'buildings.layout.noOutline' : 'buildings.layout.homeFailed', { name: problem.name })}</span></Alert>}
            {error != null && <Alert tone="danger"><span data-testid="layout-error">{toErrorText(t, error, 'buildings')}</span></Alert>}
            {footprints.isError && <Alert tone="danger">{t('common.error')}</Alert>}
            {footprints.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
            {footprints.isSuccess && levelUnits.length === 0 && <p className="text-sm text-ink-500" data-testid="layout-empty">{t('buildings.layout.empty')}</p>}

            <svg
              ref={svgRef}
              role="group"
              aria-labelledby="layout-svg-title layout-svg-desc"
              viewBox={`${view.minX} ${view.minZ} ${view.width} ${view.height}`}
              className="max-h-[36rem] w-full touch-none select-none rounded-xl border border-ink-200 bg-white [&>g:focus-visible~g.layout-selected>path]:stroke-emerald-900"
              data-testid="layout-plan"
              onPointerMove={onMove}
              onPointerUp={(e) => endDrag(e, true)}
              onPointerCancel={(e) => endDrag(e, false)}
              onLostPointerCapture={(e) => endDrag(e, false)}
            >
              <title id="layout-svg-title">{t('buildings.layout.svgTitle', { level: level?.name ?? '' })}</title>
              <desc id="layout-svg-desc">{t('buildings.layout.svgDesc', { count: levelUnits.length })}</desc>
              {levelUnits.map((item) => { // a STABLE DOM order: re-inserting the focused node would make a real browser blur it (the selected one is painted on top by the overlay below)
                const id = item.unit.homeId;
                const isSelected = id === selectedId;
                const rings = placedRings(item.outline, item.pose);
                const at = outlineCentroid(rings);
                return (
                  <g
                    key={id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    aria-label={t('buildings.layout.unitAria', { name: labelOf(id) })}
                    data-testid={`layout-unit-${id}`}
                    className="cursor-grab outline-none focus-visible:[&>path]:stroke-emerald-900"
                    onPointerDown={(e) => onUnitDown(e, item)}
                    onFocus={() => setSelectedId(id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(id); } }}
                  >
                    {rings.map((poly, i) => (
                      <path key={i} d={poly.map(ringPath).join('')} fillRule="evenodd" strokeWidth={fontSize / 12} className="fill-emerald-500/20 stroke-emerald-600" />
                    ))}
                    {at && <text x={at[0]} y={at[1]} fontSize={fontSize} textAnchor="middle" dominantBaseline="central" className="pointer-events-none fill-ink-950">{labelOf(id)}</text>}
                  </g>
                );
              })}
              {selected && (
                <g data-testid="layout-selected-overlay" aria-hidden="true" className="layout-selected pointer-events-none">
                  {selectedRings.map((poly, i) => (
                    <path key={i} d={poly.map(ringPath).join('')} fillRule="evenodd" strokeWidth={fontSize / 6} className="fill-emerald-500/20 stroke-emerald-700" />
                  ))}
                  {selectedAt && <text x={selectedAt[0]} y={selectedAt[1]} fontSize={fontSize} textAnchor="middle" dominantBaseline="central" className="fill-ink-950">{labelOf(selected.unit.homeId)}</text>}
                </g>
              )}
              {marks.map((m) => m.polygons.map((poly, i) => (
                <path key={`${m.a}-${m.b}-${i}`} d={poly.map(ringPath).join('')} fillRule="evenodd" data-testid={`layout-overlap-${m.a}-${m.b}-${i}`} className="pointer-events-none fill-danger-600/40 stroke-danger-600" strokeWidth={fontSize / 14} />
              )))}
              {live?.snaps.map((s, i) => (
                <line key={i} x1={s.a[0]} y1={s.a[1]} x2={s.b[0]} y2={s.b[1]} data-testid="layout-snapline" className="pointer-events-none stroke-emerald-900" strokeWidth={fontSize / 8} strokeDasharray={`${fontSize / 2} ${fontSize / 3}`} />
              ))}
              {northAngle !== null && (
                <g role="img" aria-label={t('buildings.north.preview', { deg: northToDegrees(northAngle) })} transform={`translate(${view.minX + view.width - arrowRadius * 1.6} ${view.minZ + arrowRadius * 1.8})`}>
                  <NorthArrow radians={northAngle} radius={arrowRadius} fontSize={fontSize * 1.2} />
                </g>
              )}
            </svg>

            {marks.length > 0 && (
              <div data-testid="layout-overlaps" role="status">
                <h3 className="text-sm font-medium text-danger-600">{t('buildings.layout.overlapsTitle')}</h3>
                <ul className="mt-1 space-y-0.5 text-sm text-ink-700">
                  {marks.map((m) => <li key={`${m.a}-${m.b}`}>{t('buildings.layout.overlap', { a: labelOf(m.a), b: labelOf(m.b), area: areaFormat.format(m.area) })}</li>)}
                </ul>
              </div>
            )}

            <div className={`${tone} space-y-2 p-3`}>
              {selected && pose ? (
                <>
                  <p className="text-sm font-medium">{t('buildings.layout.selected', { name: labelOf(selected.unit.homeId) })}</p>
                  <p className="text-sm tabular-nums text-ink-700" data-testid="layout-pose" data-x={poseText(pose).x} data-z={poseText(pose).z} data-rot={poseText(pose).rot}>
                    {t('buildings.layout.pose', poseText(pose))}
                  </p>
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('buildings.layout.turnGroup')}>
                    <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={t('buildings.layout.turnCw', { deg: 90 })} onClick={() => turn(-90 * DEG)} data-testid="layout-rot-minus90"><RotateCw className="size-4" aria-hidden />−90°</Button>
                    <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={t('buildings.layout.turnCw', { deg: 1 })} onClick={() => turn(-DEG)} data-testid="layout-rot-minus1">−1°</Button>
                    <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={t('buildings.layout.turnCcw', { deg: 1 })} onClick={() => turn(DEG)} data-testid="layout-rot-plus1">+1°</Button>
                    <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={t('buildings.layout.turnCcw', { deg: 90 })} onClick={() => turn(90 * DEG)} data-testid="layout-rot-plus90"><RotateCcw className="size-4" aria-hidden />+90°</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={unplace} data-testid="layout-unplace">{t('buildings.layout.unplace')}</Button>
                  </div>
                </>
              ) : (
                <p className="text-sm text-ink-500">{t('buildings.layout.selectHint')}</p>
              )}
              <p className="text-xs text-ink-500">{t('buildings.layout.keys')}</p>
            </div>

            <div data-testid="layout-tray">
              <h3 className="text-sm font-medium">{t('buildings.layout.trayTitle')}</h3>
              {tray.length === 0 ? (
                <p className="mt-1 text-sm text-ink-500">{t('buildings.layout.trayEmpty')}</p>
              ) : (
                <ul className="mt-1 flex flex-wrap gap-2 text-sm">
                  {tray.map((u) => (
                    <li key={u.homeId} className="flex items-center gap-2 rounded-full border border-ink-200 bg-white py-0.5 pl-3 pr-1" data-testid={`layout-tray-${u.homeId}`}>
                      <span>{labelOf(u.homeId)}</span>
                      <Button type="button" size="sm" variant="secondary" disabled={placingAny || busy} loading={placingIds.has(u.homeId)} aria-label={t('buildings.layout.placeNamed', { name: u.name || labelOf(u.homeId) })}
                        onClick={() => void place(u)} data-testid={`layout-place-${u.homeId}`}>
                        {t('buildings.layout.place')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="text-xs text-ink-500">{t('buildings.layout.caption')}</p>
          </>
        )}
      </Card>
      {blocked && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="layout-dialog-title" aria-describedby="layout-dialog-body" data-testid="layout-dialog" className="w-full max-w-md space-y-3 rounded-xl bg-white p-5 shadow-xl">
            <h2 id="layout-dialog-title" className="text-base font-semibold">{t('buildings.layout.dialog.title')}</h2>
            <p id="layout-dialog-body" className="text-sm text-ink-700">{t('buildings.layout.dialog.body', { count: items.length })}</p>
            <div className="flex justify-end gap-2">
              <Button ref={stayRef} type="button" size="sm" variant="secondary" onClick={() => blocker.reset?.()} data-testid="layout-dialog-stay">{t('buildings.layout.dialog.stay')}</Button>
              <Button type="button" size="sm" variant="danger" onClick={() => blocker.proceed?.()} data-testid="layout-dialog-leave">{t('buildings.layout.dialog.leave')}</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
