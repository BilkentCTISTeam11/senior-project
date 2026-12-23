import { createContext, useContext, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isStorageEntry, type CostSummary, type ReferencePrice, type RunCostLine } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, RENODA_STORAGE_REFERENCE_CARD_V1 } from '@keyif/scene-schema';
import { formatPrice } from '../../catalog/catalog.api';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { Button } from '../../components/ui/Button';
import { costOf } from '../costOf';
import { TOTAL_STEP_TRY, displayTry, familyBand, inFamily, spokenNumber, type EstimateFamily } from '../kitchenPrice';
import { selectRunParts, useEditorStore } from '../editor.store';
import { useFrozenDuringRunDrag } from '../useFrozenDuringRunDrag';
import { ExternalLoadFailed } from '../external/ExternalLoadFailed';
import { withExternal } from '../external/externalCost';
import { ExternalCostGroup } from './ExternalCostGroup';
import { SurfaceCostLines } from './SurfaceCostLines';
import { Sheet } from './Sheet';
import { WallEstimateGroup } from '../wallTool/WallEstimate';

/** Client-side mirror of the server summary (same engine); the server figure is authoritative at save/inquiry time. */
function useComputedCost(enabled: boolean): CostSummary | null {
  const publicCost = useEditorStore(s => s.publicCost);
  const readOnly = useEditorStore((s) => s.readOnly);
  // CV3-05a3 (fallbacks 2 and 3): held while a run drag runs; the drop recomputes the lines once.
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const room = useEditorStore((s) => s.room);
  const templates = useEditorStore((s) => s.templates);
  const runLines = useFrozenDuringRunDrag((s) => selectRunParts(s).runLines);
  const customFurniture = useEditorStore((s) => s.customFurnitureEnabled);
  const stairs = useEditorStore((s) => s.lightStairs);
  return useMemo(() => {
    if (!enabled) return null;
    if (publicCost) return publicCost;
    if (!scene) return null;
    // CV3-05a5d (web review M1): the indicative estimate is the owner-editor's own. A shared or read-only view never computes
    // it, whether or not the share carried a cost (spec §5.3, Q6).
    const card = customFurniture && !readOnly ? RENODA_REFERENCE_CARD_V1 : undefined;
    // CV3-09j: the storage card rides with the kitchen card (same opt-in, same owner-editor-only rule).
    return costOf(scene, products, room, templates, runLines, card, card ? RENODA_STORAGE_REFERENCE_CARD_V1 : undefined, stairs);
  }, [enabled, scene, products, room, publicCost, readOnly, templates, runLines, customFurniture, stairs]);
}

/** The shell computes the summary once and shares it (pill, estimate chip and sheet), so a commit evaluates it once. */
const SharedCost = createContext<CostSummary | null | undefined>(undefined);
export const CostSummaryProvider = SharedCost.Provider;
export const useShellCost = (): CostSummary | null => useComputedCost(true);

export function useCostSummary(): CostSummary | null {
  const shared = useContext(SharedCost);
  const own = useComputedCost(shared === undefined);
  return shared === undefined ? own : shared;
}

/** Screen 13 — Cost summary panel [FR-DSN-15/16 · FR-SCAN-10 · NFR-LEG-05]: one group per vendor, grand total, "Satıcılara sor". */
export function CostSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const cost = useCostSummary();
  const products = useEditorStore((s) => s.products);
  const designId = useEditorStore((s) => s.designId);
  const readOnly = useEditorStore(s => s.readOnly);
  const dirty = useEditorStore((s) => s.dirty);
  const customFurniture = useEditorStore((s) => s.customFurnitureEnabled);
  const navigate = useNavigate();
  const externalFailed = useEditorStore((s) => s.externalFailed);
  if (!cost) return null;
  // CV3-01b §7: configured modules are quoted, never priced; listed only while custom furniture is on.
  const configured = customFurniture ? (cost.configuredLines ?? []) : [];
  // CV3-04 §8.9 (m2): run quantities, read as optional (an older API, a stored share cost) and flag-gated like the above.
  const runLines = customFurniture ? (cost.runLines ?? []) : [];
  const showKitchen = customFurniture && !readOnly && !!cost.estimate && cost.estimate.lines.some((l) => inFamily(l, 'kitchen'));
  const showStorage = customFurniture && !readOnly && !!cost.estimate && cost.estimate.lines.some((l) => inFamily(l, 'storage'));
  const showEstimate = showKitchen || showStorage;
  // CV3-10-3: the wall treatments' family ("Duvar (tahmini)"), same rules (owner-editor only, never in the grand total).
  // PRO-V1-8: the owner's off-platform products (a shared view has no such group).
  const external = cost.external;
  const walls = customFurniture && !readOnly && cost.estimate?.walls?.lines.length ? cost.estimate.walls : null;
  return (
    <Sheet title={t('editor.costTitle')} onClose={onClose}>
      {/* Review C1: a kitchen-only design is not "no products placed". */}
      {cost.vendors.length === 0 && configured.length === 0 && runLines.length === 0 && !walls && !external && <p className="text-sm text-ink-500">{t('editor.costEmpty')}</p>}
      <div className="space-y-3">
        {cost.vendors.map((v) => (
          <section key={v.vendorId} className="rounded-xl bg-white p-3.5 ring-1 ring-ink-200">
            <h3 className="mb-2 text-sm font-semibold">
              <Link to={`/v/${v.vendorSlug}`} className="hover:underline">
                {v.companyName}
              </Link>
            </h3>
            <ul className="space-y-1.5">
              {cost.lines
                .filter((l) => l.vendorId === v.vendorId)
                .map((l) => {
                  const p = products[l.productId];
                  return (
                    <li key={l.itemId} data-testid="cost-line" className="flex items-center gap-3 text-[13px]">
                      <div className="size-9 shrink-0 overflow-hidden rounded-md bg-ink-100">
                        {p?.thumbnailUrl && (
                          <img src={p.thumbnailUrl} alt="" className="size-full object-cover" />
                        )}
                      </div>
                      <Link
                        to={p ? `/p/${p.slug}` : '#'}
                        className="min-w-0 flex-1 truncate text-ink-700 hover:underline"
                      >
                        {l.name}
                        {l.variantName && <span className="text-ink-500"> · {l.variantName}</span>}
                      </Link>
                      {p && <Link to={`/p/${p.slug}`} target="_blank" rel="noopener noreferrer" className="shrink-0 text-xs text-emerald-600 underline">{t('share.productLink')}</Link>}
                      <span className="shrink-0 font-medium">
                        {formatPrice(l.unitPrice, cost.currency)}
                        {p?.displayOnly ? <DisplayOnlyBadge /> : p?.priceIndicative && <IndicativeBadge />}
                      </span>
                    </li>
                  );
                })}
            </ul>
            <SurfaceCostLines
              lines={(cost.surfaceLines ?? []).filter((line) => line.vendorId === v.vendorId)}
              currency={cost.currency}
              indicative={(productId) => products[productId]?.priceIndicative === true}
              displayOnly={(productId) => products[productId]?.displayOnly === true}
            />
            <p className="mt-2 text-right text-xs text-ink-500">
              {t('editor.subtotal')}{' '}
              <strong className="text-ink-950">{formatPrice(v.subtotal, cost.currency)}</strong>
            </p>
          </section>
        ))}
      </div>
      {configured.length > 0 && (
        <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" aria-labelledby="cost-configured">
          <h3 id="cost-configured" className="mb-2 text-sm font-semibold">{t('editor.costConfigured.title')}</h3>
          <ul className="space-y-1.5">
            {configured.map((line) => (
              <li key={line.itemId} className="flex items-center gap-3 text-[13px]">
                <span className="min-w-0 flex-1 truncate text-ink-700">{line.name}</span>
                <span className="shrink-0 text-xs text-ink-500">
                  {t('editor.costConfigured.size', {
                    width: Math.round(line.width * 100),
                    height: Math.round(line.height * 100),
                    depth: Math.round(line.depth * 100),
                  })}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-500">{t('editor.costConfigured.note')}</p>
        </section>
      )}
      {/* The estimate group carries the same worktop/plinth/cornice measures with their prices, so it replaces the quote-only rows. */}
      {showEstimate ? (
        <>
          {showKitchen && <KitchenEstimateGroup estimate={cost.estimate!} runLines={runLines} />}
          {showStorage && <KitchenEstimateGroup estimate={cost.estimate!} runLines={runLines} family="storage" />}
        </>
      ) : (
        runLines.length > 0 && <RunCostRows lines={runLines} />
      )}
      {walls && <WallEstimateGroup walls={walls} />}
      {external && externalFailed && <ExternalLoadFailed />}
      {external && <ExternalCostGroup external={external} currency={cost.currency} />}
      {external && (
        <p className="mt-4 flex items-baseline gap-2 border-t border-ink-200 pt-3 text-sm">
          <span className="flex-1">{t('editor.external.renodaTotal')}</span>
          <span className="font-medium" data-testid="cost-renoda-total">{formatPrice(cost.total, cost.currency)}</span>
        </p>
      )}
      <div className={external ? 'mt-1 flex items-baseline gap-2' : 'mt-4 flex items-baseline gap-2 border-t border-ink-200 pt-3'}>
        <p className="flex-1 text-[15px] font-semibold">{t('editor.grandTotal')}</p>
        <p className="text-base font-semibold text-emerald-600" data-testid="cost-grand-total">
          {formatPrice(withExternal(cost.total, external), cost.currency)}
        </p>
      </div>
      {showKitchen && <p className="mt-1 text-xs text-ink-700" data-testid="cost-estimate-excluded">{t('editor.kitchen.estimate.excluded')}</p>}
      {showStorage && <p className="mt-1 text-xs text-ink-700" data-testid="cost-estimate-excluded-storage">{t('editor.storage.estimate.excluded')}</p>}
      {cost.unpriced.length > 0 && (
        <p className="mt-1 text-xs text-warning-600">
          {t('editor.unpriced', { count: cost.unpriced.length })}
        </p>
      )}
      {!readOnly && <Button
        block
        data-testid="cost-ask-vendors"
        className="mt-4 rounded-[10px]"
        disabled={cost.vendors.length === 0 || dirty}
        onClick={() => navigate(`/messages/new?design=${designId}`)}
      >
        {t('editor.askVendors')}
      </Button>}
      {dirty && <p className="mt-1.5 text-center text-xs text-ink-500">{t('editor.saveFirst')}</p>}
      <p className="mt-3 text-xs text-ink-500">{t('editor.capturedNotPriced')}</p>
    </Sheet>
  );
}

/**
 * CV3-04 §8.9: the run quantities as rows ("Tezgâh · Meşe laminat · 4,12 m · 1 ek · 2 kesim", "Baza · 6,30 m",
 * "Korniş · 3,40 m"); no price (05b/07 price them on the server).
 */
function useRunPartTexts(lines: readonly RunCostLine[]): { key: string; text: string }[] {
  const { t, i18n } = useTranslation();
  const templates = useEditorStore((s) => s.templates);
  const metres = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const finishLabel = (lineId: string, kind: 'worktop' | 'frontFinish', id: string | null) => {
    if (id === null) return null;
    for (const entry of templates.values())
      if (entry.lineId === lineId) {
        const option = entry.lineOptions[kind].find((o) => o.id === id);
        return option ? (i18n.language.startsWith('tr') ? option.labelTr : option.labelEn) : id;
      }
    return id;
  };
  const rows: { key: string; text: string }[] = [];
  for (const line of lines) {
    if (line.worktop) {
      const w = line.worktop;
      rows.push({
        key: `${line.runId}:worktop`,
        text: [
          t('editor.costRuns.worktop'), finishLabel(line.lineId, 'worktop', w.finish), t('editor.costRuns.length', { length: metres.format(w.lengthM) }),
          // 04c review 8: joints and cutouts only when there are any (no "0 ek").
          ...(w.joints + w.cornerJoints ? [t('editor.costRuns.joints', { count: w.joints + w.cornerJoints })] : []),
          ...(w.cutouts.length ? [t('editor.costRuns.cutouts', { count: w.cutouts.length })] : []),
        ].filter(Boolean).join(' · '),
      });
    }
    if (line.plinth)
      rows.push({
        key: `${line.runId}:plinth`,
        text: [t('editor.costRuns.plinth'), finishLabel(line.lineId, 'frontFinish', line.plinth.finish), t('editor.costRuns.length', { length: metres.format(line.plinth.lengthM) })].filter(Boolean).join(' · '),
      });
    if (line.cornice)
      rows.push({
        key: `${line.runId}:cornice`,
        text: [t('editor.costRuns.cornice'), finishLabel(line.lineId, 'frontFinish', line.cornice.finish), t('editor.costRuns.length', { length: metres.format(line.cornice.lengthM) })].filter(Boolean).join(' · '),
      });
  }
  return rows;
}

function RunCostRows({ lines }: { lines: readonly RunCostLine[] }) {
  const { t } = useTranslation();
  const rows = useRunPartTexts(lines);
  return (
    <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" aria-labelledby="cost-runs" data-testid="cost-run-lines">
      <h3 id="cost-runs" className="mb-2 text-sm font-semibold">{t('editor.costRuns.title')}</h3>
      <ul className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.key} className="text-[13px] text-ink-700">{row.text}</li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink-500">{t('editor.costRuns.note')}</p>
    </section>
  );
}

/**
 * CV3-05a5d: the indicative kitchen estimate ("tahmini"), computed on the client from the Renoda reference card and never
 * stored, shared or sent (the server recomputes any estimate it needs from the saved design). It is a separate group:
 * it does not enter the vendor total above (spec §5.3). Visible figures keep the tr-TR lira format; each carries a
 * screen-reader twin with spoken numbers and no dash (ranges read "X ile Y arası").
 *
 * CV3-09j: the same group for the storage family ("Dolap (tahmini)", `family="storage"`): the storage modules and storage run
 * plinths, the storage band (±20 %) and its own texts (`editor.storage.estimate.*`, the kitchen's for what they share). In a scene
 * with both, each group lists its own lines and runs are numbered within their family.
 */
export function KitchenEstimateGroup({ estimate, runLines, family = 'kitchen' }: { estimate: ReferencePrice; runLines: readonly RunCostLine[]; family?: EstimateFamily }) {
  const { t, i18n } = useTranslation();
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const templates = useEditorStore((s) => s.templates);
  const lira = (kurus: number) => displayTry(kurus, TOTAL_STEP_TRY);
  const text = (name: string, options?: Record<string, string>) =>
    family === 'storage' ? t([`editor.storage.estimate.${name}`, `editor.kitchen.estimate.${name}`], options) : t(`editor.kitchen.estimate.${name}`, options);
  const measures = new Map(useRunPartTexts(runLines).map((row) => [row.key, row.text]));
  // A run is a storage run when its line's templates are storage (the same test the engine prices it by).
  const storageLineIds = new Set([...templates.values()].filter((entry) => isStorageEntry(entry)).map((entry) => entry.lineId));
  const familyRuns = runLines.filter((r) => storageLineIds.has(r.lineId) === (family === 'storage'));
  const rows = estimate.lines.filter((line) => inFamily(line, family)).map((line) => {
    let label: string;
    if (line.kind === 'module') {
      const item = scene?.items.find((i) => i.id === line.itemId);
      const name = item ? products[item.productId]?.name : undefined;
      // A line whose item is gone (scene and estimate disagree) names the module generically and shows no width.
      label = name && item?.config ? t('editor.kitchen.estimate.module', { name, cm: String(Math.round(item.config.width * 100)) }) : (name ?? text('moduleFallback'));
    } else {
      const index = familyRuns.findIndex((r) => r.runId === line.runId);
      const run =
        index < 0
          ? ''
          : family === 'storage'
            ? t('editor.storage.runLabel', { n: index + 1 })
            : t('editor.kitchen.module.runLabel', { n: index + 1, kind: t(`editor.kitchen.module.kind.${familyRuns[index]!.kind}`) });
      // The measures ("Tezgâh · Meşe laminat · 4,12 m · 1 ek") come from the quantity rows this group replaces.
      label = [measures.get(`${line.runId}:${line.kind}`) ?? t(`editor.costRuns.${line.kind}`), run].filter(Boolean).join(' · ');
    }
    return { key: `${line.kind}:${line.itemId ?? line.runId}`, label, amount: lira(line.kurus) };
  });
  const band = familyBand(estimate, family);
  const low = lira(band.low);
  const high = lira(band.high);
  return (
    <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" aria-labelledby={`cost-estimate${family === 'storage' ? '-storage' : ''}`} data-testid={family === 'storage' ? 'cost-estimate-storage' : 'cost-estimate'}>
      <h3 className="mb-2 text-sm font-semibold">
        <span id={`cost-estimate${family === 'storage' ? '-storage' : ''}`}>{text('title')}</span>
        <IndicativeBadge />
      </h3>
      {/* CV3-09j review: the "Renoda tahmini, bağlayıcı değildir" label is visible text, not only the chip's tooltip (touch has no hover). */}
      {family === 'storage' && (
        <p className="-mt-1 mb-2 text-xs text-ink-700" data-testid="cost-estimate-storage-label">
          {t('editor.storage.estimate.label')}
        </p>
      )}
      <ul className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.key} className="flex items-baseline gap-3 text-[13px] text-ink-700" data-testid="cost-estimate-line">
            <span className="min-w-0 flex-1">{row.label}</span>
            <span className="shrink-0 tabular-nums font-medium text-ink-950">
              {row.amount === 0 ? (
                <>
                  <span aria-hidden="true">{t('editor.kitchen.picker.delta.included')}</span>
                  <span className="sr-only">{t('editor.kitchen.estimate.includedSr')}</span>
                </>
              ) : (
                <>
                  <span aria-hidden="true">{t('editor.kitchen.modulePicker.price', { price: formatPrice(row.amount) })}</span>
                  <span className="sr-only">{t('editor.kitchen.modulePicker.priceSr', { amount: spokenNumber(i18n.language, row.amount) })}</span>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 flex items-baseline gap-2 border-t border-ink-100 pt-2 text-sm font-semibold" data-testid="cost-estimate-range">
        <span className="flex-1">
          <span aria-hidden="true">{text('total')}</span>
          <span className="sr-only">{text('totalSr', { low: spokenNumber(i18n.language, low), high: spokenNumber(i18n.language, high) })}</span>
        </span>
        <span className="shrink-0 tabular-nums" aria-hidden="true">
          {t('editor.kitchen.picker.range', { low: formatPrice(low), high: formatPrice(high) })}
          <span className="ml-1.5 text-xs font-normal text-ink-700">{t('editor.kitchen.estimate.vat')}</span>
        </span>
      </p>
      <p className="mt-2 text-xs text-ink-700" data-testid="cost-estimate-disclaimer">{t('editor.kitchen.estimate.disclaimer')}</p>
    </section>
  );
}
