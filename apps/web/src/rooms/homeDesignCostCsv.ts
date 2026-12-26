import type { TFunction } from 'i18next';
import { roomWithExternal, withExternal } from '../editor/external/externalCost';
import type { HomeDesignCost } from './homeDesigns.api';

/** Excel reads UTF-8 (Turkish letters) only with a byte order mark. */
const BOM = String.fromCharCode(0xfeff);

/** One CSV cell: quoted when needed, and a leading = + - @ is defused so a spreadsheet never runs a vendor's text as a formula. */
const cell = (value: string | number): string => {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",;\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * The rows of the exported cost sheet (CSV and Excel share them): money as plain numbers, one row per product / surface /
 * quote-only line and per room. The header comes first; the last `totals` rows are the totals.
 */
export function homeDesignCostRows(cost: HomeDesignCost, roomName: (roomId: string) => string, t: TFunction, runLabel: (kind?: string) => string): { rows: (string | number)[][]; totals: number } {
  const names = (ids: string[]) => ids.map(roomName).join(' / ');
  const vendorName = (id: string) => cost.vendors.find((v) => v.vendorId === id)?.companyName ?? '';
  const rows: (string | number)[][] = [[t('homeDesigns.cost.csvCols.section'), t('homeDesigns.cost.csvCols.name'), t('homeDesigns.cost.csvCols.vendor'), t('homeDesigns.cost.csvCols.rooms'), t('homeDesigns.cost.csvCols.quantity'), t('homeDesigns.cost.csvCols.unitPrice'), t('homeDesigns.cost.csvCols.total')]];
  const sec = {
    rooms: t('homeDesigns.cost.perRoom'), products: t('homeDesigns.cost.products'), surfaces: t('homeDesigns.cost.surfaces'),
    configured: t('homeDesigns.cost.configured'), runs: t('homeDesigns.cost.runs'),
  };
  for (const r of cost.rooms) {
    const room = roomWithExternal(r);
    rows.push([sec.rooms, roomName(r.roomId), '', roomName(r.roomId), room.itemCount, room.unpriced ? t('editor.external.unpriced', { count: room.unpriced }) : '', room.total]);
  }
  for (const l of cost.lines) rows.push([sec.products, l.variantName ? `${l.name} · ${l.variantName}` : l.name, vendorName(l.vendorId), names(l.roomIds), l.quantity, l.unitPrice, l.subtotal]);
  for (const l of cost.surfaceLines) rows.push([sec.surfaces, l.variantName ? `${l.name} · ${l.variantName}` : l.name, vendorName(l.vendorId), names(l.roomIds), l.quantity, l.unitPrice, l.total]);
  for (const l of cost.configuredLines) rows.push([sec.configured, l.name ?? '', '', l.roomId ? roomName(l.roomId) : '', '', '', '']);
  for (const l of cost.runLines) rows.push([sec.runs, l.name ?? runLabel(l.kind), '', l.roomId ? roomName(l.roomId) : '', '', '', '']);
  if (cost.external) {
    const section = t('editor.external.costTitle');
    for (const l of cost.external.lines)
      rows.push([section, l.name ?? t('editor.external.nameless'), t('editor.external.vendor'), names(l.roomIds), l.quantity, l.unitPrice ?? t('editor.external.noPrice'), l.total ?? '']);
    rows.push([t('editor.external.renodaTotal'), '', '', '', '', '', cost.total]);
    rows.push([t('editor.grandTotal'), '', '', '', '', '', withExternal(cost.total, cost.external)]);
  } else rows.push([t('homeDesigns.cost.total'), '', '', '', '', '', cost.total]);
  return { rows, totals: cost.external ? 2 : 1 };
}

/** The cost sheet as CSV (P3-7 §5.1). */
export function buildCostCsv(cost: HomeDesignCost, roomName: (roomId: string) => string, t: TFunction, runLabel: (kind?: string) => string): string {
  const { rows } = homeDesignCostRows(cost, roomName, t, runLabel);
  return `${BOM}${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}
