/**
 * CV3-10-3 — the wall treatments' indicative price ("Duvar (tahmini)"), the third estimate family beside the kitchen and the storage ones.
 *
 * Decision (review of 10-1): the summary's `estimate.walls` is shown exactly as the other build families are — its own group in the cost summary
 * (lines + "Duvar toplamı" band), its own floating chip ("+ Duvar ~₺X–Y tahmini") and a footer line in the tool — and, like them, never added to
 * the vendor grand total (it is a Renoda reference, not a vendor price). The engine's `estimate.low/mid/high` stay kitchen + storage: no screen
 * shows that sum (every figure goes through a family band, `familyBand`), so folding the walls in would only make the kitchen band a
 * three-way difference for no visible gain, and would change the 10-1 goldens.
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { WALL_TREATMENT_SPREAD_BP, type WallTreatmentPrice, type WallTreatmentPriceLine } from '@keyif/scene-engine';
import { isDesignZoneOfKind } from '@keyif/scene-schema';
import { formatPrice } from '../../catalog/catalog.api';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';
import { useEditorStore } from '../editor.store';
import { TOTAL_STEP_TRY, displayTry, spokenNumber } from '../kitchenPrice';
import { useCostSummary } from '../sheets/CostSheet';
import { familyOfStyle } from './wallToolActions';

/** The built-in lines of the "Gizli aydınlatma" group (owner Q5). */
const isLighting = (l: WallTreatmentPriceLine): boolean => l.kind === 'lightLine' || l.kind === 'stairLight';

/** The walls band (whole design, or one zone's lines) in whole lira steps, KDV included; null while there is none. */
export function useWallRange(zoneId?: string): { low: number; high: number } | null {
  const cost = useCostSummary();
  return useMemo(() => {
    const walls = cost?.estimate?.walls;
    if (!walls?.lines.length) return null;
    // CV3-11: the light lines have their own group in the cost summary, so the walls figure leaves them out.
    const lines = walls.lines.filter((l) => !isLighting(l) && (!zoneId || l.zoneId === zoneId));
    if (!lines.length) return null;
    const band = lines.length === walls.lines.length ? walls : bandOf(lines);
    return { low: displayTry(band.low, TOTAL_STEP_TRY), high: displayTry(band.high, TOTAL_STEP_TRY) };
  }, [cost, zoneId]);
}

function bandOf(lines: readonly WallTreatmentPriceLine[]): { low: number; high: number } {
  const mid = lines.reduce((sum, l) => sum + l.kurus, 0);
  const spread = Math.round((mid * WALL_TREATMENT_SPREAD_BP) / 10_000);
  return { low: mid - spread, high: mid + spread };
}

/** The floating "+ Duvar ~₺X–Y tahmini" pill (hidden while the wall tool is open: its footer says the same) or the tool's footer line. */
export function WallEstimateChip({ placement = 'floating', zoneId }: { placement?: 'floating' | 'footer'; zoneId?: string }) {
  const { t, i18n } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  const toolOpen = useEditorStore((s) => s.sheet === 'wallTool');
  const range = useWallRange(zoneId);
  if (!range || (placement === 'floating' && toolOpen)) return null;
  const sr = t('editor.wallTool.estimate.chipSr', { low: spokenNumber(i18n.language, range.low), high: spokenNumber(i18n.language, range.high) });
  const high = new Intl.NumberFormat('tr-TR').format(range.high);
  if (placement === 'footer')
    return (
      <button
        type="button"
        onClick={() => openSheet('cost')}
        data-testid="wall-estimate-line"
        title={t('editor.storage.estimate.label')}
        aria-label={sr}
        className="min-h-11 min-w-0 flex-1 rounded-lg px-1 text-left text-xs leading-tight text-ink-700 transition-[transform,background-color] active:scale-95 active:bg-ink-200 motion-reduce:active:scale-100"
      >
        <span aria-hidden="true">{t('editor.wallTool.estimate.line', { low: formatPrice(range.low), high })}</span>
      </button>
    );
  return (
    <button
      type="button"
      onClick={() => openSheet('cost')}
      data-testid="running-total-walls"
      title={t('editor.storage.estimate.label')}
      aria-label={sr}
      className={cn('pointer-events-auto flex min-h-11 flex-wrap items-center gap-x-1.5 rounded-full bg-ink-50 px-3.5 py-1 text-xs font-semibold max-md:mr-14', FLOAT_SHADOW)}
    >
      <span aria-hidden="true">{t('editor.wallTool.estimate.chip', { low: formatPrice(range.low), high })}</span>
      <span aria-hidden="true" className="font-normal text-ink-700">
        {t('editor.kitchen.estimate.vat')}
      </span>
    </button>
  );
}

/**
 * The cost summary of `estimate.walls`: the wall treatments ("Duvar", recess extras included) and, as a group of its own, the CV3-11 light lines
 * ("Gizli aydınlatma", owner Q5). Each with its own band; an empty group is not shown.
 */
export function WallEstimateGroup({ walls }: { walls: WallTreatmentPrice }) {
  const lighting = walls.lines.filter(isLighting);
  const rest = walls.lines.filter((l) => !isLighting(l));
  return (
    <>
      {rest.length > 0 && <EstimateSection family="walls" lines={rest} band={lighting.length ? bandOf(rest) : walls} />}
      {lighting.length > 0 && <EstimateSection family="lighting" lines={lighting} band={rest.length ? bandOf(lighting) : walls} />}
    </>
  );
}

const SECTION_KEYS = {
  walls: {
    title: 'editor.wallTool.estimate.title',
    total: 'editor.wallTool.estimate.total',
    totalSr: 'editor.wallTool.estimate.totalSr',
    excluded: 'editor.wallTool.estimate.excluded',
  },
  lighting: {
    title: 'editor.cost.lighting.title',
    total: 'editor.cost.lighting.total',
    totalSr: 'editor.cost.lighting.totalSr',
    excluded: 'editor.cost.lighting.excluded',
  },
} as const;

/** The sheet's two wall groups as data, for the Excel list: each with its title, rows and band in whole lira. */
export function useWallEstimateGroups(walls: WallTreatmentPrice | null): { title: string; rows: { label: string; amount: number }[]; low: number; high: number }[] {
  const { t } = useTranslation();
  const all = walls?.lines ?? [];
  const lighting = all.filter(isLighting);
  const rest = all.filter((l) => !isLighting(l));
  const restRows = useWallEstimateRows(rest);
  const lightingRows = useWallEstimateRows(lighting);
  const group = (family: keyof typeof SECTION_KEYS, rows: { label: string; amount: number }[], band: { low: number; high: number }) => ({
    title: t(SECTION_KEYS[family].title),
    rows,
    low: displayTry(band.low, TOTAL_STEP_TRY),
    high: displayTry(band.high, TOTAL_STEP_TRY),
  });
  if (!walls) return [];
  return [
    ...(rest.length ? [group('walls', restRows, lighting.length ? bandOf(rest) : walls)] : []),
    ...(lighting.length ? [group('lighting', lightingRows, rest.length ? bandOf(lighting) : walls)] : []),
  ];
}

/** One row per price line: "Lambri · Çıtalı · Duvar 2 · 7,20 m²", with its amount in whole lira (KDV included). */
function useWallEstimateRows(lines: readonly WallTreatmentPriceLine[]): { key: string; label: string; amount: number }[] {
  const { t, i18n } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const zones = useEditorStore((s) => s.scene?.designZones);
  const number = (v: number) => v.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return lines.map((line) => {
    const zone = zones?.find((z) => z.id === line.zoneId);
    const wallId =
      zone && isDesignZoneOfKind(zone, 'WALL_ZONE') ? zone.wallId : zone && isDesignZoneOfKind(zone, 'LIGHT_LINE') && zone.host.kind === 'WALL' ? zone.host.wallId : undefined;
    const index = wallId !== undefined && room?.walls ? room.walls.findIndex((w) => w.id === wallId) : -1;
    const wall = index >= 0 ? t('editor.kitchen.pick.wall', { n: index + 1 }) : '';
    let label: string;
    if (line.kind === 'wallPanel' && line.style)
      label = [t(`editor.wallTool.family.${familyOfStyle(line.style)}`), t(`editor.wallTool.style.${line.style}`), wall, `${number(line.quantity)} m²`].filter(Boolean).join(' · ');
    else if (line.kind === 'lightLine' && line.lightType) label = [t(`editor.cost.walls.lightLine.${line.lightType}`), wall, `${number(line.quantity)} m`].filter(Boolean).join(' · ');
    else if (line.kind === 'stairLight')
      label = [t('editor.cost.walls.stairLight'), line.unit === 'PIECE' ? t('editor.stairLight.pieces', { count: line.quantity }) : `${number(line.quantity)} m`].join(' · ');
    else if (line.kind === 'recessBackGlow') label = [t('editor.cost.walls.recessBackGlow'), wall, `${number(line.quantity)} m²`].filter(Boolean).join(' · ');
    else if (line.kind === 'led') label = [t('editor.wallTool.led.title'), wall, `${number(line.quantity)} m`].filter(Boolean).join(' · ');
    else label = [t('editor.wallTool.estimate.recess', { count: line.quantity }), wall].filter(Boolean).join(' · ');
    return { key: `${line.kind}:${line.zoneId}`, label, amount: displayTry(line.kurus, TOTAL_STEP_TRY) };
  });
}

/** One cost-summary group: its rows and its band. */
function EstimateSection({ family, lines, band }: { family: keyof typeof SECTION_KEYS; lines: readonly WallTreatmentPriceLine[]; band: { low: number; high: number } }) {
  const { t, i18n } = useTranslation();
  const lira = (kurus: number) => displayTry(kurus, TOTAL_STEP_TRY);
  const rows = useWallEstimateRows(lines);
  const low = lira(band.low);
  const high = lira(band.high);
  const keys = SECTION_KEYS[family];
  return (
    <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" aria-labelledby={`cost-estimate-${family}`} data-testid={`cost-estimate-${family}`}>
      <h3 className="mb-2 text-sm font-semibold">
        <span id={`cost-estimate-${family}`}>{t(keys.title)}</span>
        <IndicativeBadge />
      </h3>
      <p className="-mt-1 mb-2 text-xs text-ink-700">{t('editor.storage.estimate.label')}</p>
      <ul className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.key} className="flex items-baseline gap-3 text-[13px] text-ink-700" data-testid="cost-estimate-wall-line">
            <span className="min-w-0 flex-1">{row.label}</span>
            <span className="shrink-0 tabular-nums font-medium text-ink-950">
              <span aria-hidden="true">{t('editor.kitchen.modulePicker.price', { price: formatPrice(row.amount) })}</span>
              <span className="sr-only">{t('editor.kitchen.modulePicker.priceSr', { amount: spokenNumber(i18n.language, row.amount) })}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 border-t border-ink-100 pt-2 text-sm font-semibold" data-testid={`cost-estimate-${family}-range`}>
        <span>
          <span aria-hidden="true">{t(keys.total)}</span>
          <span className="sr-only">{t(keys.totalSr, { low: spokenNumber(i18n.language, low), high: spokenNumber(i18n.language, high) })}</span>
        </span>
        <span className="ml-auto text-right tabular-nums" aria-hidden="true">
          {t('editor.kitchen.picker.range', { low: formatPrice(low), high: formatPrice(high) })}
          <span className="ml-1.5 text-xs font-normal text-ink-700">{t('editor.kitchen.estimate.vat')}</span>
        </span>
      </p>
      <p className="mt-2 text-xs text-ink-700">{t(keys.excluded)}</p>
    </section>
  );
}
