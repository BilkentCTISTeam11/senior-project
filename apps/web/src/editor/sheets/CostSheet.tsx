import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { type PricedProduct, type RunCostLine, summarizeCost } from '@keyif/scene-engine';
import { CONFIG_MODULE_CATEGORY_SLUG } from '@keyif/scene-schema';
import { formatPrice } from '../../catalog/catalog.api';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { Button } from '../../components/ui/Button';
import { selectRunParts, useEditorStore } from '../editor.store';
import { pricedEditorSurface } from '../surfaceProducts';
import { SurfaceCostLines } from './SurfaceCostLines';
import { Sheet } from './Sheet';

/** Client-side mirror of the server summary (same engine); the server figure is authoritative at save/inquiry time. */
export function useCostSummary() {
  const publicCost = useEditorStore(s => s.publicCost);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const room = useEditorStore((s) => s.room);
  const templates = useEditorStore((s) => s.templates);
  const runLines = useEditorStore((s) => selectRunParts(s).runLines);
  return useMemo(() => {
    if (publicCost) return publicCost;
    if (!scene) return null;
    const priced = new Map<string, PricedProduct>();
    for (const p of Object.values(products)) {
      priced.set(p.id, {
        surface: pricedEditorSurface(p),
        opening: p.available && p.opening ? { openingType: p.opening.openingType } : undefined,
        // CV3-01b: a template product is never priced by its list price or vendor (as on the server). The reserved leaf
        // holds template products only, so it marks one whose line is DRAFT too (served with `configTemplate: null`).
        ...(p.configTemplate || p.categorySlug === CONFIG_MODULE_CATEGORY_SLUG
          ? { configTemplate: { lineId: p.configTemplate?.lineId ?? '' } }
          : {}),
        // CV2-16e0b: plumbed from the catalogue like the server does; priced from 16e0c on.
        ...(p.paramSpec
          ? { paramSpec: { priceUnit: p.paramSpec.priceUnit, basePrice: p.paramSpec.basePrice, minBillable: p.paramSpec.minBillable, revision: p.paramSpec.revision } }
          : {}),
        productId: p.id,
        name: p.name,
        price: p.price,
        currency: p.currency,
        vendor: p.vendor,
        variants: p.variants.map((v) => ({
          id: v.id,
          name: v.name,
          priceDelta: v.priceDelta,
        })),
      });
    }
    // CV3-04 §8.2: the run lines come from the one `runPartsFor` selector (the layer's computation, with the editor's
    // dims), never a second run of the engine.
    return summarizeCost(scene, priced, room ?? undefined, templates, undefined, { runLines });
  }, [scene, products, room, publicCost, templates, runLines]);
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
  if (!cost) return null;
  // CV3-01b §7: configured modules are quoted, never priced; listed only while custom furniture is on.
  const configured = customFurniture ? (cost.configuredLines ?? []) : [];
  // CV3-04 §8.9 (m2): run quantities, read as optional (an older API, a stored share cost) and flag-gated like the above.
  const runLines = customFurniture ? (cost.runLines ?? []) : [];
  return (
    <Sheet title={t('editor.costTitle')} onClose={onClose}>
      {/* Review C1: a kitchen-only design is not "no products placed". */}
      {cost.vendors.length === 0 && configured.length === 0 && runLines.length === 0 && <p className="text-sm text-ink-500">{t('editor.costEmpty')}</p>}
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
                        {p?.priceIndicative && <IndicativeBadge />}
                      </span>
                    </li>
                  );
                })}
            </ul>
            <SurfaceCostLines
              lines={(cost.surfaceLines ?? []).filter((line) => line.vendorId === v.vendorId)}
              currency={cost.currency}
              indicative={(productId) => products[productId]?.priceIndicative === true}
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
      {runLines.length > 0 && <RunCostRows lines={runLines} />}
      <div className="mt-4 flex items-baseline gap-2 border-t border-ink-200 pt-3">
        <p className="flex-1 text-[15px] font-semibold">{t('editor.grandTotal')}</p>
        <p className="text-base font-semibold text-emerald-600">
          {formatPrice(cost.total, cost.currency)}
        </p>
      </div>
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
function RunCostRows({ lines }: { lines: readonly RunCostLine[] }) {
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
