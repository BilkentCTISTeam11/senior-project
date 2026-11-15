import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ensureRoomWallIds } from '../../rooms/rooms.api';
import { useTranslation } from 'react-i18next';
import { designLayerIssues, designOf, effectiveRoom, profileRoom, wallsOf, wallThicknessOf, type DesignRoom } from '@keyif/scene-engine';
import { isDesignZoneOfKind, type DesignZone, type Joinery, type MaterialRef, type NewWall, type WallZone } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { wallMaterialsInGroup } from '../materials';
import { Sheet } from '../sheets/Sheet';
import { useCostSummary } from '../sheets/CostSheet';
import { SurfacePicker } from '../sheets/SurfaceCatalog';
import { FreeColorField } from '../sheets/FreeColorField';
import { formatSurfaceRate } from '../sheets/SurfaceCostLines';
import { surfaceRef } from '../surfaceProducts';
import { finishColor } from '../designZones/zoneColors';
import { finishLabel } from '../designZones/zoneText';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import {
  JOINERY_BASE_MAX_CM,
  JOINERY_DEPTH_MAX_CM,
  JOINERY_DEPTH_MIN_CM,
  LINING_MAX_CM,
  LINING_MIN_CM,
  NEW_WALL_MAX_CM,
  NEW_WALL_MIN_CM,
  NICHE_MIN_CM,
  NICHE_SCHEMA_MAX_CM,
  applyJoineryPreset,
  deleteDesignItem,
  joineryOf,
  newWallsOf,
  nicheMaxCm,
  renameDesignItem,
  setJoineryFinish,
  setJoinerySize,
  setLining,
  setNewWallFinish,
  setNewWallSize,
  setNiche,
  setWallItemRect,
  setWallZoneFinish,
  wallIdOf,
  wallIdsReady,
  wallIndexOfId,
  wallZonesOf,
} from './designWallActions';
import { useDesignWallEdit, type JoineryType, type WallTool } from './designWalls.store';
import { WallThicknessField } from './WallThicknessField';
import { useWallProfileStore } from '../wallProfile.store';
import { wallThicknessEnabled } from '../wallThicknessGate';
import { itemRect, WallStrip } from './WallStrip';
import { wallNoticeText } from './wallText';
import { layerIssueText } from '../designZones/zoneText';

const btn = 'min-h-11 min-w-11';
const JOINERY_TYPES: JoineryType[] = ['tv-unit', 'wardrobe', 'shelving', 'bench', 'custom'];
const m2 = (v: number) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);

/**
 * LV-8f-2/3 (spec §3.2): the "Duvar" panel. It picks a wall, shows its wall strip (the editor of the wall's panels and joinery boxes), lists the wall's
 * items (panels, boxes) and the room's new walls, and edits the selected one: name, typed span / heights, finish (catalogue product, free colour and
 * the nearest-paint card for a panel; library / free colour only for a box, never priced, no suggestion), lining or niche (with the niche cap shown),
 * box type and sizes, new-wall thickness and hanging, delete, the cost lines and the live refusal texts. Every edit is one scene commit.
 */
export function DesignWallsPanel() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designWallsEnabled && !s.readOnly);
  const open = useDesignWallEdit((s) => s.open);
  const wallId = useDesignWallEdit((s) => s.wallId);
  const selectedId = useDesignWallEdit((s) => s.selectedId);
  const tool = useDesignWallEdit((s) => s.tool);
  const notice = useDesignWallEdit((s) => s.notice);
  const snapOn = useDesignZoneEdit((s) => s.snapOn);
  const joineryType = useDesignWallEdit((s) => s.joineryType);
  const zonesSurface = useDesignZoneEdit((s) => s.surface);
  const room = useEditorStore((s) => s.room);
  const wallThicknessOn = useEditorStore((s) => s.wallThicknessEnabled);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const scene = useEditorStore((s) => s.scene);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const products = useEditorStore((s) => s.products);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  // LV-8k-2: the room under its wall profile (shared walls read as the default body: 0.08 niche cap, WARNING for stored deeper niches).
  const wallProfile = useWallProfileStore((s) => s.profile);
  const effective = useMemo(() => (room ? (effectiveRoom(profileRoom(room, wallProfile), { designZones: layer }) as DesignRoom) : null), [room, layer, wallProfile]);
  const design = useMemo(() => (effective ? designOf(effective) : null), [effective]);
  const issues = useMemo(() => (room && design && layer?.length ? designLayerIssues(layer, design, baseline ?? []) : []), [room, design, layer, baseline]);
  const cost = useCostSummary();
  const productNames = useMemo(() => new Map(Object.values(products).map((p) => [p.id, p.name] as const)), [products]);
  // The panel and the room sheets share the one panel slot; the zone panel is exclusive with this one.
  const sheet = useEditorStore((s) => s.sheet);
  useEffect(() => {
    if (sheet !== null && useDesignWallEdit.getState().open) useDesignWallEdit.getState().close();
  }, [sheet]);
  useEffect(() => {
    if (zonesSurface !== null && useDesignWallEdit.getState().open) useDesignWallEdit.getState().close();
  }, [zonesSurface]);
  useEffect(() => {
    if (!enabled && useDesignWallEdit.getState().open) useDesignWallEdit.getState().close();
  }, [enabled]);
  const ready = wallIdsReady(room);
  // Rooms saved before wall ids: minting runs once when the panel opens (idempotent on the server); the room then reloads with its ids.
  const roomId = useEditorStore((s) => s.roomId);
  const qc = useQueryClient();
  const mint = useMutation({
    mutationFn: (id: string) => ensureRoomWallIds(id),
    onSuccess: (view, id) => {
      if (!view?.document?.walls) return;
      qc.setQueryData(['room', id], view);
      if (useEditorStore.getState().roomId === id) useEditorStore.getState().setRoom(view.document);
    },
  });
  const minting = open && !ready && room !== null && mint.isPending;
  useEffect(() => {
    if (open && room && !wallIdsReady(room) && roomId && mint.isIdle) mint.mutate(roomId);
  }, [open, room, roomId, mint]);
  // A wall picked before ids existed (or one that vanished) is replaced by the first wall.
  useEffect(() => {
    if (!open || !room || !ready) return;
    if (wallId === null || wallIndexOfId(room, wallId) < 0) useDesignWallEdit.getState().selectWall(wallIdOf(room, 0) ?? null);
  }, [open, room, ready, wallId]);
  if (!enabled || !open || !room || !scene || !effective || !design) return null;

  const ui = useDesignWallEdit.getState;
  const walls = wallsOf(room.floorPolygon);
  const wallIndex = wallId ? wallIndexOfId(room, wallId) : -1;
  const wall = walls[wallIndex];
  const zones = wallId ? wallZonesOf(layer ?? [], wallId) : [];
  const boxes = wallId ? joineryOf(layer ?? [], wallId) : [];
  const newWalls = newWallsOf(layer ?? []);
  const selected = (layer ?? []).find((z) => z.id === selectedId && (isDesignZoneOfKind(z, 'WALL_ZONE') || isDesignZoneOfKind(z, 'JOINERY') || isDesignZoneOfKind(z, 'NEW_WALL')));
  const issuesOf = (id: string) => issues.filter((i) => i.zoneIds.includes(id) || i.details?.otherZoneId === id || i.zoneIds.length === 0);
  const finishName = (f: MaterialRef | undefined) => finishLabel(t, f, productNames);
  const startTool = (next: WallTool) => {
    // The strip tools work in this panel; the new wall tool draws on the 2D plan.
    if (next === 'newWall' && useEditorStore.getState().cameraMode !== 'FLOOR_PLAN') useEditorStore.getState().setCameraMode('FLOOR_PLAN');
    ui().setTool(tool === next ? 'select' : next);
  };
  const hint =
    tool === 'panel' ? t('editor.design.wall.hint.panel')
    : tool === 'joinery' ? t('editor.design.wall.hint.joinery')
    : tool === 'newWall' ? t('editor.design.wall.hint.newWall')
    : t('editor.design.wall.hint.select');
  const nameOf = (z: DesignZone, i: number, key: string) => (z as { name?: string }).name ?? t(key, { n: i + 1 });

  return (
    <Sheet title={t('editor.design.wall.title')} onClose={() => ui().close()} id="design-walls-panel">
      <div data-testid="design-walls-panel" className="space-y-4">
        {!ready ? (
          <div role="status" data-testid="wall-ids-missing" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <strong className="block">{t('editor.design.wall.ids')}</strong>
            {minting ? <span data-testid="wall-ids-spinner" aria-busy="true">…</span> : t(mint.isError ? 'editor.design.wall.idsFailed' : 'editor.design.wall.idsText')}
          </div>
        ) : (
          <>
            <div role="group" aria-label={t('editor.design.wall.pick')} className="flex flex-wrap gap-2">
              {walls.map((w) => (
                <Button key={w.index} type="button" size="sm" className={btn} variant={wallIndex === w.index ? 'primary' : 'secondary'} aria-pressed={wallIndex === w.index} data-testid="wall-pick" data-wall-index={w.index} onClick={() => ui().selectWall(wallIdOf(room, w.index) ?? null)}>
                  {t('editor.design.wall.n', { n: w.index + 1 })}
                </Button>
              ))}
            </div>

            <div role="group" aria-label={t('editor.design.zone.add')} className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className={btn} variant={tool === 'panel' ? 'primary' : 'secondary'} aria-pressed={tool === 'panel'} data-testid="wall-tool-panel" onClick={() => startTool('panel')}>
                {t('editor.design.wall.tool.panel')}
              </Button>
              <Button type="button" size="sm" className={btn} variant={tool === 'joinery' ? 'primary' : 'secondary'} aria-pressed={tool === 'joinery'} data-testid="wall-tool-joinery" onClick={() => startTool('joinery')}>
                {t('editor.design.joinery.add')}
              </Button>
              <Button type="button" size="sm" className={btn} variant={tool === 'newWall' ? 'primary' : 'secondary'} aria-pressed={tool === 'newWall'} data-testid="wall-tool-newwall" onClick={() => startTool('newWall')}>
                {t('editor.design.newWall.add')}
              </Button>
              <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="wall-snap" onClick={() => useDesignZoneEdit.getState().toggleSnap()}>
                {t('editor.areaEdit.snap')}
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="wall-undo" onClick={() => useEditorStore.getState().undo()}>
                {t('editor.areaEdit.undo')}
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="wall-redo" onClick={() => useEditorStore.getState().redo()}>
                {t('editor.areaEdit.redo')}
              </Button>
            </div>
            {tool === 'joinery' && (
              <div role="group" aria-label={t('editor.design.joinery.preset')} className="flex flex-wrap gap-2">
                {JOINERY_TYPES.map((k) => (
                  <Button key={k} type="button" size="sm" className={btn} variant={joineryType === k ? 'primary' : 'secondary'} aria-pressed={joineryType === k} data-testid={`wall-joinery-type-${k}`} onClick={() => ui().setJoineryType(k)}>
                    {t(`editor.design.joinery.type.${k}`)}
                  </Button>
                ))}
              </div>
            )}
            <p data-testid="wall-hint" className="text-xs text-ink-600">
              {hint}
            </p>

            {wall && wallId && <WallStrip wallId={wallId} wallIndex={wallIndex} length={wall.length} room={effective} />}
            {wallThicknessEnabled() && wallThicknessOn && wall && wallId && <WallThicknessField key={wallId} room={room} wallId={wallId} wallIndex={wallIndex} design={design} />}
            <p role="status" aria-live="polite" className="sr-only" data-testid="wall-announce">
              <Announce />
            </p>

            {zones.length + boxes.length === 0 ? (
              <p data-testid="wall-empty" className="text-sm text-ink-500">
                {t('editor.design.wall.empty')}
              </p>
            ) : (
              <ul aria-label={t('editor.design.wall.items')} className="space-y-1.5">
                {[...zones, ...boxes].map((z, i) => {
                  const red = issuesOf(z.id).some((q) => q.severity === 'BLOCK' && q.zoneIds.length > 0);
                  const isBox = isDesignZoneOfKind(z, 'JOINERY');
                  const area = isBox ? null : design.wallZones.find((w) => w.zoneId === z.id)?.area;
                  return (
                    <li key={z.id}>
                      <button type="button" data-testid="wall-row" data-zone-id={z.id} aria-pressed={z.id === selectedId} onClick={() => ui().select(z.id === selectedId ? null : z.id)} className={cn('flex min-h-11 w-full items-center gap-3 rounded-xl bg-white px-3 text-left text-sm ring-2', z.id === selectedId ? 'ring-emerald-500' : 'ring-ink-200', red && 'ring-danger-600')}>
                        <span aria-hidden className="size-6 shrink-0 rounded border border-ink-200" style={{ backgroundColor: finishColor((z as WallZone).finish, '#c9b79c') }} />
                        <span className="min-w-0 flex-1 truncate">{nameOf(z, i, 'editor.design.zone.defaultName')}</span>
                        <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-600">{t(isBox ? 'editor.design.wall.kind.joinery' : 'editor.design.wall.kind.zone')}</span>
                        {area !== null && area !== undefined && <span className="shrink-0 text-xs text-ink-500">{t('editor.design.zone.area', { area: m2(area) })}</span>}
                        {red && <span className="shrink-0 text-xs font-semibold text-danger-600">!</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <section aria-label={t('editor.design.newWall.list')} className="space-y-1.5">
              <h3 className="text-sm font-medium">{t('editor.design.newWall.list')}</h3>
              {newWalls.length === 0 ? (
                <p className="text-xs text-ink-500">{t('editor.design.newWall.none')}</p>
              ) : (
                <ul className="space-y-1.5">
                  {newWalls.map((w, i) => {
                    const red = issuesOf(w.id).some((q) => q.severity === 'BLOCK' && q.zoneIds.length > 0);
                    return (
                      <li key={w.id}>
                        <button type="button" data-testid="newwall-row" data-zone-id={w.id} aria-pressed={w.id === selectedId} onClick={() => ui().select(w.id === selectedId ? null : w.id)} className={cn('flex min-h-11 w-full items-center gap-3 rounded-xl bg-white px-3 text-left text-sm ring-2', w.id === selectedId ? 'ring-emerald-500' : 'ring-ink-200', red && 'ring-danger-600')}>
                          <span aria-hidden className="size-6 shrink-0 rounded border border-ink-200" style={{ backgroundColor: finishColor(w.finish) }} />
                          <span className="min-w-0 flex-1 truncate">{nameOf(w, i, 'editor.design.newWall.item')}</span>
                          <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-600">{t('editor.design.wall.kind.newWall')}</span>
                          {red && <span className="shrink-0 text-xs font-semibold text-danger-600">!</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}

        {notice && (
          <p role="alert" data-testid="wall-panel-notice" data-code={notice.code} className="rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
            {wallNoticeText(t, notice)}
          </p>
        )}

        {selected && ready && (
          <SelectedItem key={selected.id} zone={selected} index={[...zones, ...boxes, ...newWalls].findIndex((q) => q.id === selected.id)} effective={effective} design={design} issues={issuesOf(selected.id)} cost={cost} finishName={finishName} wallLength={wall?.length ?? 0} />
        )}
      </div>
    </Sheet>
  );
}

/** The screen-reader line of the last gesture ("Güncellendi"); its own component so the panel does not re-render per announce. */
function Announce() {
  const text = useDesignWallEdit((s) => s.announce);
  return <>{text}</>;
}

/** A typed cm field: the value follows the stored one (undo, a drag) and is committed on blur / Enter. */
function CmField({ label, value, min, max, testid, onCommit }: { label: string; value: number; min?: number; max?: number; testid: string; onCommit: (cm: number) => void }) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(String(value));
  }
  const commit = () => {
    const cm = Number(text.replace(',', '.'));
    if (Number.isFinite(cm)) {
      if (Math.round(cm * 100) / 100 !== value) onCommit(cm);
    } else setText(String(value));
  };
  return (
    <label className="text-xs text-ink-600">
      {label}
      <input
        type="number"
        inputMode="decimal"
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        step={1}
        value={text}
        data-testid={testid}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className="mt-1 h-11 w-28 rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-900"
      />
    </label>
  );
}

const cm = (m: number): number => Math.round(m * 1000) / 10;

function SelectedItem({
  zone,
  index,
  effective,
  design,
  issues,
  cost,
  finishName,
  wallLength,
}: {
  zone: DesignZone;
  index: number;
  effective: DesignRoom;
  design: ReturnType<typeof designOf>;
  issues: ReturnType<typeof designLayerIssues>;
  cost: ReturnType<typeof useCostSummary>;
  finishName: (f: MaterialRef | undefined) => string;
  wallLength: number;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState((zone as { name?: string }).name ?? '');
  const isZone = isDesignZoneOfKind(zone, 'WALL_ZONE');
  const isBox = isDesignZoneOfKind(zone, 'JOINERY');
  const isNew = isDesignZoneOfKind(zone, 'NEW_WALL');
  const rect = isZone || isBox ? itemRect(zone, effective.ceilingHeight) : null;
  const finish = (zone as { finish?: MaterialRef }).finish;
  const room = useEditorStore((s) => s.room)!;
  const wallIndex = isZone || isBox ? wallIndexOfId(room, (zone as WallZone | Joinery).wallId) : -1;
  const lines = (cost?.surfaceLines ?? []).filter((l) => l.zoneIds?.includes(zone.id));
  const current: MaterialRef = finish ?? { key: surfaceRef(useEditorStore.getState().scene!, 'WALL', isZone || isBox ? wallIndex : undefined).key };
  const materialColorEnabled = useEditorStore((s) => s.materialColorEnabled);
  const setRect = (patch: Partial<NonNullable<typeof rect>>) => rect && setWallItemRect(zone.id, { ...rect, ...patch });
  const resolved = isZone ? design.wallZones.find((w) => w.zoneId === zone.id) : undefined;
  const wallProfile = useWallProfileStore((s) => s.profile);
  const cap = nicheMaxCm(room, Math.max(0, wallIndex), wallProfile);
  const library = wallMaterialsInGroup('paint');
  const liningCm = isZone && (zone as WallZone).protrusion !== undefined ? cm((zone as WallZone).protrusion!) : null;
  const nicheCm = isZone && (zone as WallZone).niche !== undefined ? cm((zone as WallZone).niche!) : null;
  return (
    <section data-testid="wall-details" aria-label={t('editor.design.wall.details')} className="space-y-4 border-t border-ink-100 pt-4">
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1 text-xs text-ink-600">
          {t('editor.design.zone.name')}
          <input
            type="text"
            maxLength={40}
            value={name}
            data-testid="wall-name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name !== ((zone as { name?: string }).name ?? '') && renameDesignItem(zone.id, name)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            placeholder={t(isNew ? 'editor.design.newWall.item' : 'editor.design.zone.defaultName', { n: index + 1 })}
            className="mt-1 h-11 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-900"
          />
        </label>
        <Button type="button" size="sm" className={btn} variant="danger" data-testid="wall-delete" onClick={() => deleteDesignItem(zone.id)}>
          {t('editor.design.zone.delete')}
        </Button>
      </div>

      {issues.length > 0 && (
        <ul data-testid="wall-issues" className="space-y-1">
          {issues.map((i, k) => (
            <li key={`${i.code}-${k}`} role="alert" data-code={i.code} className={cn('rounded-xl px-3 py-1.5 text-xs', i.severity === 'BLOCK' ? 'bg-danger-50 text-danger-600' : 'bg-amber-50 text-amber-800')}>
              {layerIssueText(t, i.code, i.details, i.message)}
            </li>
          ))}
        </ul>
      )}

      {rect && (
        <div data-testid="wall-rect" className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <CmField label={t('editor.design.wall.field.from')} value={cm(rect.u0)} min={0} testid="wall-field-from" onCommit={(v) => setRect({ u0: v / 100 })} />
            <CmField label={t('editor.design.wall.field.to')} value={cm(rect.u1)} min={1} testid="wall-field-to" onCommit={(v) => setRect({ u1: v / 100 })} />
            <CmField label={t('editor.design.wall.field.bottom')} value={cm(rect.y0)} min={0} testid="wall-field-bottom" onCommit={(v) => setRect({ y0: v / 100 })} />
            {isZone && <CmField label={t('editor.design.wall.field.top')} value={cm(rect.y1)} min={1} testid="wall-field-top" onCommit={(v) => setRect({ y1: v / 100 })} />}
          </div>
          {isZone && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="wall-whole" onClick={() => setRect({ u0: 0, u1: Math.round(wallLength * 100) / 100 })}>
                {t('editor.design.wall.all')}
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="wall-full-height" onClick={() => setRect({ y0: 0, y1: effective.ceilingHeight })}>
                {t('editor.design.wall.ceilingToFloor')}
              </Button>
            </div>
          )}
        </div>
      )}

      {isZone && (
        <div data-testid="wall-depth" className="space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <CmField label={t('editor.design.wall.lining')} value={liningCm ?? 0} min={0} max={LINING_MAX_CM} testid="wall-lining" onCommit={(v) => (v === 0 ? setLining(zone.id, null) : setLining(zone.id, v))} />
            <CmField label={t('editor.design.wall.niche')} value={nicheCm ?? 0} min={0} max={NICHE_SCHEMA_MAX_CM} testid="wall-niche" onCommit={(v) => (v === 0 ? setNiche(zone.id, null) : setNiche(zone.id, v))} />
          </div>
          <p className="text-xs text-ink-600" data-testid="wall-niche-cap">
            {t('editor.design.wall.nicheCap', { cm: cap, body: Math.round(wallThicknessOf(profileRoom(room, wallProfile), Math.max(0, wallIndex)) * 100) })} · {LINING_MIN_CM}–{LINING_MAX_CM} / {NICHE_MIN_CM}–{cap}
          </p>
          {liningCm !== null && (
            <p data-testid="wall-lining-effect" className="text-xs text-ink-700">
              {t('editor.design.wall.liningEffect', { cm: liningCm })}
            </p>
          )}
          {nicheCm !== null && (
            <p data-testid="wall-niche-effect" className="text-xs text-ink-700">
              {t('editor.design.wall.nicheEffect')}
              {resolved?.nicheDepth !== undefined && Math.round(resolved.nicheDepth * 100) < nicheCm ? ` · ${Math.round(resolved.nicheDepth * 100)} cm` : ''}
            </p>
          )}
        </div>
      )}

      {isBox && (
        <div data-testid="wall-joinery" className="space-y-3">
          <div role="group" aria-label={t('editor.design.joinery.preset')} className="flex flex-wrap gap-2">
            {JOINERY_TYPES.map((k) => (
              <Button key={k} type="button" size="sm" className={btn} variant={(zone as Joinery).type === k ? 'primary' : 'secondary'} aria-pressed={(zone as Joinery).type === k} data-testid={`joinery-preset-${k}`} onClick={() => applyJoineryPreset(zone.id, k)}>
                {t(`editor.design.joinery.type.${k}`)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <CmField label={t('editor.design.joinery.depth')} value={cm((zone as Joinery).depth)} min={JOINERY_DEPTH_MIN_CM} max={JOINERY_DEPTH_MAX_CM} testid="joinery-depth" onCommit={(v) => setJoinerySize(zone.id, { depthCm: v })} />
            <CmField label={t('editor.design.joinery.height')} value={cm((zone as Joinery).height)} min={20} testid="joinery-height" onCommit={(v) => setJoinerySize(zone.id, { heightCm: v })} />
            <CmField label={t('editor.design.joinery.base')} value={cm((zone as Joinery).baseY)} min={0} max={JOINERY_BASE_MAX_CM} testid="joinery-base" onCommit={(v) => setJoinerySize(zone.id, { baseCm: v })} />
          </div>
          <p data-testid="joinery-unpriced" className="rounded-xl bg-ink-100 px-3 py-2 text-xs text-ink-700">
            {t('editor.design.joinery.unpriced')}
          </p>
        </div>
      )}

      {isNew && (
        <div data-testid="wall-newwall" className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <CmField label={t('editor.design.newWall.thickness')} value={cm((zone as NewWall).depth)} min={NEW_WALL_MIN_CM} max={NEW_WALL_MAX_CM} testid="newwall-thickness" onCommit={(v) => setNewWallSize(zone.id, { thicknessCm: v })} />
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={(zone as NewWall).drop !== undefined} data-testid="newwall-hanging" onChange={(e) => setNewWallSize(zone.id, { dropCm: e.target.checked ? 30 : null })} />
              {t('editor.design.newWall.hanging')}
            </label>
            {(zone as NewWall).drop !== undefined && <CmField label={t('editor.design.newWall.drop')} value={cm((zone as NewWall).drop!)} min={1} testid="newwall-drop" onCommit={(v) => setNewWallSize(zone.id, { dropCm: v })} />}
          </div>
        </div>
      )}

      <div data-testid="wall-finish">
        <h3 className="mb-2 text-sm font-medium">{t(isNew ? 'editor.design.newWall.finish' : isBox ? 'editor.design.joinery.finish' : 'editor.design.finish.title')}</h3>
        <p className="mb-2 text-xs text-ink-600">{t('editor.design.finish.current', { name: finishName(finish) })}</p>
        {isBox ? (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2 md:grid-cols-4">
              {library.map((m) => (
                <button key={m.key} type="button" aria-pressed={!current.colorHex && current.key === m.key} data-testid="joinery-library" onClick={() => setJoineryFinish(zone.id, { key: m.key })} className={cn('min-h-11 overflow-hidden rounded-xl bg-white text-left text-xs ring-2', !current.colorHex && current.key === m.key ? 'ring-emerald-500' : 'ring-ink-200')}>
                  <span aria-hidden className="block h-10 w-full" style={{ backgroundColor: m.color }} />
                  <span className="block truncate px-2 py-1">{t(`editor.materials.${m.nameKey}`, { defaultValue: m.key })}</span>
                </button>
              ))}
            </div>
            {materialColorEnabled && <FreeColorField key={current.colorHex ?? ''} target="WALL" current={current} onPick={(m) => setJoineryFinish(zone.id, m)} noSuggest />}
          </div>
        ) : (
          <SurfacePicker
            target="WALL"
            current={current}
            onPick={(m) => (isNew ? setNewWallFinish(zone.id, m) : setWallZoneFinish(zone.id, m))}
            memoryKey="WALL"
            scrollMemory={false}
            hideLibrary
            {...(isZone ? { zoneSuggest: { room: effective, zone: zone as WallZone } } : {})}
          >
            <div className="grid grid-cols-3 gap-2 md:grid-cols-4">
              {library.map((m) => (
                <button key={m.key} type="button" aria-pressed={!current.productId && !current.colorHex && current.key === m.key} onClick={() => (isNew ? setNewWallFinish(zone.id, { key: m.key }) : setWallZoneFinish(zone.id, { key: m.key }))} className={cn('min-h-11 overflow-hidden rounded-xl bg-white text-left text-xs ring-2', !current.productId && !current.colorHex && current.key === m.key ? 'ring-emerald-500' : 'ring-ink-200')}>
                  <span aria-hidden className="block h-10 w-full" style={{ backgroundColor: m.color }} />
                  <span className="block truncate px-2 py-1">{t(`editor.materials.${m.nameKey}`, { defaultValue: m.key })}</span>
                </button>
              ))}
            </div>
          </SurfacePicker>
        )}
      </div>

      {!isBox && (
        <div data-testid="wall-cost">
          <h3 className="mb-1 text-sm font-medium">{t('editor.design.cost.title')}</h3>
          {lines.length === 0 ? (
            <p className="text-xs text-ink-600">{t('editor.design.cost.none')}</p>
          ) : (
            <ul className="space-y-1">
              {lines.map((l) => (
                <li key={`${l.productId}-${l.variantName ?? ''}-${l.target}`} data-testid="wall-cost-line" className="flex flex-wrap justify-between gap-2 text-xs">
                  <span className="text-ink-700">
                    {l.name}
                    {l.variantName ? ` · ${l.variantName}` : ''} · {formatSurfaceRate(l, cost?.currency)}
                  </span>
                  <strong>{formatPrice(l.total, cost?.currency)}</strong>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
