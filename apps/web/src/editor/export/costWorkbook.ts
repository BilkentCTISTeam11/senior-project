import type { TFunction } from 'i18next';
import type { ConfiguredCostLine, CostSummary } from '@keyif/scene-engine';
import { buildXlsx, type XlsxCell, type XlsxRow, type XlsxSheet } from '../../lib/xlsx';
import { withExternal } from '../external/externalCost';
import { surfaceTargetLabel } from '../sheets/SurfaceCostLines';

/** A group of indicative figures as the cost sheet shows it: whole lira, KDV included. */
export interface EstimateGroup {
  title: string;
  rows: { label: string; amount: number }[];
  low: number;
  high: number;
}

export interface RoomCostList {
  cost: CostSummary;
  configured: readonly ConfiguredCostLine[];
  /** Worktop, plinth and cornice quantities of the runs. */
  runParts: readonly { name: string; finish: string | null; lengthM: number; extras: string[] }[];
  /** Never part of a total; they go to a sheet of their own. */
  estimates: readonly EstimateGroup[];
}

/** Equal entries become one, counted. */
function counted<T>(items: readonly T[], key: (item: T) => string): { item: T; quantity: number }[] {
  const groups = new Map<string, { item: T; quantity: number }>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.quantity++;
    else groups.set(key(item), { item, quantity: 1 });
  }
  return [...groups.values()];
}

/** The single room's cost sheet as an Excel workbook (task 74): the sheet's figures, identical products as one row. */
export function buildRoomCostXlsx({ cost, configured, runParts, estimates }: RoomCostList, t: TFunction): Uint8Array {
  const col = (name: string) => t(`editor.costExcel.cols.${name}`);
  const header: XlsxRow = { cells: ['section', 'name', 'variant', 'vendor', 'detail', 'quantity', 'unit', 'unitPrice', 'total'].map(col) };
  const rows: XlsxRow[] = [header];
  const add = (row: { section: string; name?: string | null; variant?: string | null; vendor?: string; detail?: string; quantity?: number; unit?: string; unitPrice?: number | null; total?: number | null }, bold = false) => {
    const money = (value?: number | null): XlsxCell => (value === undefined || value === null ? null : { money: value });
    rows.push({ bold, cells: [row.section, row.name, row.variant, row.vendor, row.detail, row.quantity, row.unit, money(row.unitPrice), money(row.total)] });
  };
  const piece = t('editor.costExcel.piece');
  const products = t('homeDesigns.cost.products');

  for (const vendor of cost.vendors) {
    const lines = cost.lines.filter((l) => l.vendorId === vendor.vendorId);
    for (const { item: l, quantity } of counted(lines, (l) => JSON.stringify([l.productId, l.variantName, l.unitPrice])))
      add({ section: products, name: l.name, variant: l.variantName, vendor: vendor.companyName, quantity, unit: piece, unitPrice: l.unitPrice, total: Math.round(l.unitPrice * quantity * 100) / 100 });
    for (const l of (cost.surfaceLines ?? []).filter((s) => s.vendorId === vendor.vendorId))
      add({ section: t('editor.surfaceProducts.costGroup'), name: l.name, variant: l.variantName, vendor: vendor.companyName, detail: surfaceTargetLabel(l, t), quantity: l.quantity, unit: l.unit === 'M2' ? 'm²' : 'L', unitPrice: l.unitPrice, total: l.total });
    add({ section: t('editor.subtotal'), vendor: vendor.companyName, total: vendor.subtotal }, true);
  }

  const size = (l: ConfiguredCostLine) => t('editor.costConfigured.size', { width: Math.round(l.width * 100), height: Math.round(l.height * 100), depth: Math.round(l.depth * 100) });
  for (const { item: l, quantity } of counted(configured, (l) => JSON.stringify([l.productId, size(l)])))
    add({ section: t('editor.costConfigured.title'), name: l.name, detail: size(l), quantity, unit: piece });
  for (const part of runParts)
    add({ section: t('editor.costRuns.title'), name: part.name, variant: part.finish, detail: part.extras.join(' · '), quantity: part.lengthM, unit: 'm' });

  const external = cost.external;
  if (external) {
    for (const l of external.lines)
      add({ section: t('editor.external.costTitle'), name: l.name ?? t('editor.external.nameless'), vendor: t('editor.external.vendor'), detail: l.unitPrice === null ? t('editor.external.noPrice') : undefined, quantity: l.quantity, unit: piece, unitPrice: l.unitPrice, total: l.total });
    add({ section: t('editor.subtotal'), vendor: t('editor.external.vendor'), total: external.subtotal }, true);
    add({ section: t('editor.external.renodaTotal'), total: cost.total }, true);
  }
  add({ section: t('editor.grandTotal'), total: withExternal(cost.total, external) }, true);

  const notes = [
    ...(cost.unpriced.length ? [t('editor.unpriced', { count: cost.unpriced.length })] : []),
    ...(external?.unpricedCount ? [t('editor.external.unpriced', { count: external.unpricedCount })] : []),
    ...(configured.length ? [t('editor.costConfigured.note')] : []),
    ...(runParts.length ? [t('editor.costRuns.note')] : []),
  ];
  if (notes.length) rows.push({ cells: [] }, ...notes.map((note) => ({ cells: [note] })));

  const sheets: XlsxSheet[] = [{ name: t('editor.costExcel.sheet'), widths: [28, 40, 20, 24, 24, 10, 8, 16, 16], rows }];
  if (estimates.length) {
    const estimateRows: XlsxRow[] = [{ cells: ['group', 'name', 'estimate', 'low', 'high'].map(col) }];
    for (const group of estimates) {
      for (const row of group.rows) estimateRows.push({ cells: [group.title, row.label, { money: row.amount }] });
      estimateRows.push({ bold: true, cells: [group.title, t('editor.costExcel.range'), null, { money: group.low }, { money: group.high }] });
    }
    estimateRows.push({ cells: [] }, { cells: [t('editor.costExcel.estimateNote')] });
    sheets.push({ name: t('editor.costExcel.estimateSheet'), widths: [28, 56, 24, 16, 16], rows: estimateRows });
  }
  return buildXlsx(sheets, cost.currency === 'TRY' ? {} : { moneyFormat: `#,##0.00 "${cost.currency}"` });
}
