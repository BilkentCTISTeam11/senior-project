import type { TFunction } from 'i18next';
import { buildXlsx, type XlsxCell } from '../lib/xlsx';
import { homeDesignCostRows } from './homeDesignCostCsv';
import type { HomeDesignCost } from './homeDesigns.api';

/** The unit price and amount columns of `homeDesignCostRows`. */
const MONEY_COLUMNS = new Set([5, 6]);

/** The cost sheet of a home design set as an Excel workbook: the same rows as the CSV, money as money. */
export function buildCostXlsx(cost: HomeDesignCost, roomName: (roomId: string) => string, t: TFunction, runLabel: (kind?: string) => string): Uint8Array {
  const { rows, totals } = homeDesignCostRows(cost, roomName, t, runLabel);
  return buildXlsx([
    {
      name: t('homeDesigns.cost.title'),
      widths: [24, 44, 24, 28, 14, 18, 18],
      rows: rows.map((row, r) => ({
        bold: r >= rows.length - totals,
        cells: row.map((value, c): XlsxCell => (r > 0 && MONEY_COLUMNS.has(c) && typeof value === 'number' ? { money: value } : value)),
      })),
    },
  ]);
}
