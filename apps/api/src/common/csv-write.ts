/** UTF-8 byte order mark so Excel opens Turkish characters correctly. */
export const CSV_BOM = '﻿';

/**
 * One RFC 4180 line. Cells that a spreadsheet would read as a formula (=, +, -, @, tab, CR) are prefixed with
 * an apostrophe so exported user content cannot run as a formula (CSV injection).
 */
export function csvLine(cells: (string | number | null | undefined)[]): string {
  return (
    cells
      .map((cell) => {
        if (cell === null || cell === undefined) return '';
        let text = String(cell);
        // a real number (a negative size delta) is data, not a formula: only text is defanged
        if (typeof cell !== 'number' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      })
      .join(',') + '\r\n'
  );
}
