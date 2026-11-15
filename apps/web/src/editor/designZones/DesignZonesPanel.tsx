import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ceilingArea, designLayerIssues, designOf, effectiveRoom, floorArea, type DesignRoom, type EditableZone } from '@keyif/scene-engine';
import type { MaterialRef } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { useProfiledRoom } from '../wallProfile.store';
import { FLOOR_MATERIALS, wallMaterialsInGroup } from '../materials';
import { Sheet } from '../sheets/Sheet';
import { useCostSummary } from '../sheets/CostSheet';
import { SurfacePicker } from '../sheets/SurfaceCatalog';
import { selectCeilingHoles } from '../ceilingHoleSelectors';
import { ceilingZoneHoleFit } from '../three/DesignCeilingZones';
import { formatSurfaceRate } from '../sheets/SurfaceCostLines';
import { surfaceRef } from '../surfaceProducts';
import { deleteZone, levelUnderZone, renameZone, setZoneFinish, setZoneLevel, zonesOfSurface } from './designZoneActions';
import { useDesignZoneEdit, type ZoneSurface, type ZoneTool } from './designZones.store';
import { finishColor } from './zoneColors';
import { finishLabel, layerIssueText, zoneNoticeText } from './zoneText';

const btn = 'min-h-11 min-w-11';
const m2 = (v: number) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);

/**
 * LV-8e-3 (spec §1.2, §2.2): the "Bölgeler" panel for the floor or the ceiling. It lists the zones of the surface (badge "Tasarım", area, finish swatch,
 * a red mark while the layer refuses it), starts the creation tools in the plan (Dikdörtgen, Çiz, Çizgiyle böl), and edits the selected zone: name,
 * finish (the existing surface catalogue sheet + free colour, with the nearest-paint card), the level of a floor zone (relative rise entered, absolute
 * level shown), delete, the cost impact (from the cost summary's zone lines) and the live refusal texts. Every edit is one scene commit.
 */
export function DesignZonesPanel() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designZonesEnabled && !s.readOnly);
  const surface = useDesignZoneEdit((s) => s.surface);
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const scene = useEditorStore((s) => s.scene);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const products = useEditorStore((s) => s.products);
  const selectedId = useDesignZoneEdit((s) => s.selectedId);
  const tool = useDesignZoneEdit((s) => s.tool);
  const notice = useDesignZoneEdit((s) => s.notice);
  const relevel = useDesignZoneEdit((s) => s.relevel);
  const cameraMode = useEditorStore((s) => s.cameraMode);
  const profiled = useProfiledRoom(room); // LV-8k-2: the room under its wall profile (the same object without one)
  const effective = useMemo(() => (profiled ? (effectiveRoom(profiled, { designZones: layer }) as DesignRoom) : null), [profiled, layer]);
  const design = useMemo(() => (effective ? designOf(effective) : null), [effective]);
  const issues = useMemo(() => (room && design && layer?.length ? designLayerIssues(layer, design, baseline ?? []) : []), [room, design, layer, baseline]);
  const cost = useCostSummary();
  // Product names by id (a Map, not a product-keyed lookup: the item-size guard reviews those).
  const productNames = useMemo(() => new Map(Object.values(products).map((p) => [p.id, p.name] as const)), [products]);
  const zones = useMemo(() => (surface ? zonesOfSurface(layer ?? [], surface) : []), [layer, surface]);
  const selected = zones.find((z) => z.id === selectedId);
  // The zone panel and the room sheets share the one panel slot: another sheet opening closes this one.
  const sheet = useEditorStore((s) => s.sheet);
  useEffect(() => {
    if (sheet !== null && useDesignZoneEdit.getState().surface) useDesignZoneEdit.getState().close();
  }, [sheet]);
  // Leaving the editor (readOnly, a closed design) closes the panel.
  useEffect(() => {
    if (!enabled && useDesignZoneEdit.getState().surface) useDesignZoneEdit.getState().close();
  }, [enabled]);
  if (!enabled || !surface || !room || !scene || !effective || !design) return null;

  const ui = useDesignZoneEdit.getState;
  const nameOf = (z: EditableZone, i: number) => z.name ?? t('editor.design.zone.defaultName', { n: i + 1 });
  const finishName = (f: MaterialRef | undefined) => finishLabel(t, f, productNames);
  const covered = surface === 'FLOOR' ? design.floorFinishes.reduce((a, f) => a + f.area, 0) : design.ceilingZones.reduce((a, c) => a + c.area, 0);
  const total = surface === 'FLOOR' ? floorArea(effective) : ceilingArea(effective);
  const base = surfaceRef(scene, surface);
  const issuesOf = (id: string) => issues.filter((i) => i.zoneIds.includes(id) || i.details?.otherZoneId === id || i.zoneIds.length === 0);
  const startTool = (next: ZoneTool) => {
    // The creation tools draw on the 2D plan.
    if (useEditorStore.getState().cameraMode !== 'FLOOR_PLAN') useEditorStore.getState().setCameraMode('FLOOR_PLAN');
    ui().setTool(tool === next ? 'select' : next);
  };
  const planeText = (id: string) => {
    const c = design.ceilingZones.find((q) => q.zoneId === id);
    if (!c) return null;
    return c.planeKey === 'flat' ? t('editor.design.plane.flat') : t('editor.design.plane.area', { n: Number(c.planeKey.split(':')[1]) + 1 });
  };

  // A ceiling zone whose plane has an opening crossing its edge is not drawn (see `ceilingZoneHoleFit`): say so.
  const resolvedCeiling = selected && surface === 'CEILING' ? design.ceilingZones.find((c) => c.zoneId === selected.id) : undefined;
  const hiddenByOpening = Boolean(
    resolvedCeiling &&
      'skip' in ceilingZoneHoleFit(resolvedCeiling, selectCeilingHoles({ scene, room: effective, products, validation: useEditorStore.getState().validation, dragging: false, selectedId: null })),
  );
  return (
    <Sheet title={t('editor.design.title')} onClose={() => ui().close()} id="design-zones-panel">
      <div data-testid="design-zones-panel" className="space-y-4">
        <div role="group" aria-label={t('editor.design.surface.group')} className="flex rounded-xl bg-ink-200 p-1">
          {(['FLOOR', 'CEILING'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={surface === s}
              data-testid={`zone-surface-${s}`}
              onClick={() => ui().setSurface(s)}
              className={cn('min-h-11 flex-1 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40', surface === s && 'bg-white shadow-sm')}
            >
              {t(`editor.design.surface.${s}`)}
            </button>
          ))}
        </div>
        <p data-testid="zone-remainder" className="text-xs text-ink-600">
          {t('editor.design.zone.remainder', { surface: t(`editor.design.surface.${surface}`).toLowerCase(), finish: finishName(base), area: m2(Math.max(0, total - covered)) })}
        </p>

        <div role="group" aria-label={t('editor.design.zone.add')} className="flex flex-wrap gap-2">
          {(['rect', 'draw', 'split'] as const).map((k) => (
            <Button key={k} type="button" size="sm" className={btn} variant={tool === k ? 'primary' : 'secondary'} aria-pressed={tool === k} data-testid={`zone-tool-${k}`} onClick={() => startTool(k)}>
              {t(k === 'rect' ? 'editor.design.zone.rect' : k === 'draw' ? 'editor.design.zone.draw' : 'editor.design.zone.splitLine')}
            </Button>
          ))}
        </div>
        {tool !== 'select' && cameraMode !== 'FLOOR_PLAN' && <p className="text-xs text-ink-600">{t('editor.design.hint.planOnly')}</p>}

        {zones.length === 0 ? (
          <p data-testid="zone-empty" className="text-sm text-ink-500">
            {t('editor.design.zone.empty')}
          </p>
        ) : (
          <ul aria-label={t('editor.design.zone.list')} className="space-y-1.5">
            {zones.map((z, i) => {
              const red = issuesOf(z.id).some((q) => q.severity === 'BLOCK' && q.zoneIds.length > 0);
              const area = (surface === 'FLOOR' ? design.floorFinishes.find((f) => f.zoneId === z.id)?.area : design.ceilingZones.find((c) => c.zoneId === z.id)?.area) ?? 0;
              return (
                <li key={z.id}>
                  <button
                    type="button"
                    data-testid="zone-row"
                    data-zone-id={z.id}
                    aria-pressed={z.id === selectedId}
                    onClick={() => ui().select(z.id === selectedId ? null : z.id)}
                    className={cn('flex min-h-11 w-full items-center gap-3 rounded-xl bg-white px-3 text-left text-sm ring-2', z.id === selectedId ? 'ring-emerald-500' : 'ring-ink-200', red && 'ring-danger-600')}
                  >
                    <span aria-hidden className="size-6 shrink-0 rounded border border-ink-200" style={{ backgroundColor: finishColor(z.finish) }} />
                    <span className="min-w-0 flex-1 truncate">{nameOf(z, i)}</span>
                    <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-600">{t('editor.design.zone.badge')}</span>
                    <span className="shrink-0 text-xs text-ink-500">{t('editor.design.zone.area', { area: m2(area) })}</span>
                    {red && <span className="shrink-0 text-xs font-semibold text-danger-600">!</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {notice && (
          <p role="alert" data-testid="zone-panel-notice" data-code={notice.code} className="rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
            {zoneNoticeText(t, notice)}
          </p>
        )}
        {relevel && relevel.count > 0 && (
          <p role="status" data-testid="zone-relevel" className="rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {t('editor.design.relevel.moved', { count: relevel.count })}
          </p>
        )}
        {relevel && relevel.skipped > 0 && (
          <p role="status" data-testid="zone-relevel-skipped" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t('editor.design.relevel.skipped', { count: relevel.skipped })}
          </p>
        )}

        {selected && (
          <SelectedZone
            key={selected.id}
            zone={selected}
            index={zones.indexOf(selected)}
            surface={surface}
            effective={effective}
            issues={issuesOf(selected.id)}
            plane={planeText(selected.id)}
            hiddenByOpening={hiddenByOpening}
            cost={cost}
            finishName={finishName}
          />
        )}
      </div>
    </Sheet>
  );
}

function SelectedZone({
  zone,
  index,
  surface,
  effective,
  issues,
  plane,
  hiddenByOpening,
  cost,
  finishName,
}: {
  zone: EditableZone;
  index: number;
  surface: ZoneSurface;
  effective: DesignRoom;
  issues: ReturnType<typeof designLayerIssues>;
  plane: string | null;
  hiddenByOpening: boolean;
  cost: ReturnType<typeof useCostSummary>;
  finishName: (f: MaterialRef | undefined) => string;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(zone.name ?? '');
  const elevation = (zone as { elevation?: number }).elevation;
  const under = surface === 'FLOOR' ? levelUnderZone(zone.id) : 0;
  const riseCm = elevation === undefined ? null : Math.round((elevation - under) * 100);
  const [rise, setRise] = useState(riseCm === null ? '15' : String(riseCm));
  // The typed value follows the zone's own rise when it changes elsewhere (undo, the toggle): adjusted during render, not in an effect.
  const [shownRise, setShownRise] = useState(riseCm);
  if (shownRise !== riseCm) {
    setShownRise(riseCm);
    setRise(riseCm === null ? '15' : String(riseCm));
  }
  const lines = (cost?.surfaceLines ?? []).filter((l) => l.zoneIds?.includes(zone.id));
  const finish = zone.finish as MaterialRef | undefined;
  const applyRise = () => {
    const cm = Number(rise.replace(',', '.'));
    if (Number.isFinite(cm)) {
      if (Math.round(cm) !== riseCm) setZoneLevel(zone.id, Math.round(cm));
    }
    else useDesignZoneEdit.getState().setNotice({ code: 'levelRange' });
  };
  const current: MaterialRef = finish ?? { key: surfaceRef(useEditorStore.getState().scene!, surface).key };
  const onPick = (material: MaterialRef) => setZoneFinish(zone.id, material);
  const library = surface === 'FLOOR' ? FLOOR_MATERIALS : wallMaterialsInGroup('paint');
  return (
    <section data-testid="zone-details" aria-label={t('editor.design.zone.details')} className="space-y-4 border-t border-ink-100 pt-4">
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1 text-xs text-ink-600">
          {t('editor.design.zone.name')}
          <input
            type="text"
            maxLength={40}
            value={name}
            data-testid="zone-name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name !== (zone.name ?? '') && renameZone(zone.id, name)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            placeholder={t('editor.design.zone.defaultName', { n: index + 1 })}
            className="mt-1 h-11 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-900"
          />
        </label>
        <Button type="button" size="sm" className={btn} variant="danger" data-testid="zone-delete" onClick={() => deleteZone(zone.id)}>
          {t('editor.design.zone.delete')}
        </Button>
      </div>
      {plane && (
        <p data-testid="zone-plane" className="text-xs text-ink-600">
          {plane}
        </p>
      )}
      {hiddenByOpening && (
        <p role="alert" data-testid="zone-hidden-opening" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t('editor.design.ceilingOpening')}
        </p>
      )}
      {issues.length > 0 && (
        <ul data-testid="zone-issues" className="space-y-1">
          {issues.map((i, k) => (
            <li key={`${i.code}-${k}`} role="alert" data-code={i.code} className={cn('rounded-xl px-3 py-1.5 text-xs', i.severity === 'BLOCK' ? 'bg-danger-50 text-danger-600' : 'bg-amber-50 text-amber-800')}>
              {layerIssueText(t, i.code, i.details, i.message)}
            </li>
          ))}
        </ul>
      )}

      {surface === 'FLOOR' && (
        <div data-testid="zone-level" className="space-y-2">
          <h3 className="text-sm font-medium">{t('editor.design.level.title')}</h3>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={elevation !== undefined}
              data-testid="zone-level-toggle"
              onChange={(e) => (e.target.checked ? setZoneLevel(zone.id, 15) : setZoneLevel(zone.id, null))}
              className="size-5"
            />
            {t(elevation !== undefined ? 'editor.design.level.on' : 'editor.design.level.off')}
          </label>
          {elevation !== undefined && (
            <div className="flex items-end gap-2">
              <label className="text-xs text-ink-600">
                {t('editor.design.level.rise')}
                <input
                  type="number"
                  inputMode="decimal"
                  min={2}
                  max={60}
                  step={1}
                  value={rise}
                  data-testid="zone-level-rise"
                  onChange={(e) => setRise(e.target.value)}
                  onBlur={applyRise}
                  onKeyDown={(e) => e.key === 'Enter' && applyRise()}
                  className="mt-1 h-11 w-28 rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-900"
                />
              </label>
              <p data-testid="zone-level-absolute" className="pb-3 text-xs text-ink-600">
                {t('editor.design.level.absolute', { cm: Math.round(elevation * 100) })}
              </p>
            </div>
          )}
        </div>
      )}

      <div data-testid="zone-finish">
        <h3 className="mb-2 text-sm font-medium">{t('editor.design.finish.title')}</h3>
        <p className="mb-2 text-xs text-ink-600">{t('editor.design.finish.current', { name: finishName(finish) })}</p>
        <SurfacePicker target={surface} current={current} onPick={onPick} memoryKey={surface} scrollMemory={false} zoneSuggest={{ room: effective, zone }} {...(surface === 'FLOOR' ? { hideLibrary: true } : {})}>
          <div className="grid grid-cols-3 gap-2 md:grid-cols-4">
            {library.map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={!current.productId && !current.colorHex && current.key === m.key}
                onClick={() => onPick({ key: m.key })}
                className={cn('min-h-11 overflow-hidden rounded-xl bg-white text-left text-xs ring-2', !current.productId && !current.colorHex && current.key === m.key ? 'ring-emerald-500' : 'ring-ink-200')}
              >
                <span aria-hidden className="block h-10 w-full" style={{ backgroundColor: m.color }} />
                <span className="block truncate px-2 py-1">{t(`editor.materials.${m.nameKey}`, { defaultValue: m.key })}</span>
              </button>
            ))}
          </div>
        </SurfacePicker>
      </div>

      <div data-testid="zone-cost">
        <h3 className="mb-1 text-sm font-medium">{t('editor.design.cost.title')}</h3>
        {lines.length === 0 ? (
          <p className="text-xs text-ink-600">{t('editor.design.cost.none')}</p>
        ) : (
          <ul className="space-y-1">
            {lines.map((l) => (
              <li key={`${l.productId}-${l.variantName ?? ''}-${l.target}`} data-testid="zone-cost-line" className="flex flex-wrap justify-between gap-2 text-xs">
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
    </section>
  );
}
