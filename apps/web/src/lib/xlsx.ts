/**
 * A small .xlsx writer without a dependency: sheets of text and number cells, one money format, bold rows, column widths and
 * a frozen header row, in a store-only zip. A text cell is an inline string, so it is never read as a formula.
 */
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Text, a plain number, a money amount, or an empty cell. */
export type XlsxCell = string | number | { money: number } | null | undefined;
export interface XlsxRow {
  cells: XlsxCell[];
  bold?: boolean;
}
export interface XlsxSheet {
  name: string;
  /** Column widths in characters, from column A. */
  widths?: number[];
  /** The first row is the header: it is bold and stays in view. */
  rows: XlsxRow[];
}

const MAX_CELL_TEXT = 32_767;
// Everything XML 1.0 does not allow, lone surrogates included.
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

const escapeXml = (text: string): string =>
  text
    .replace(NOT_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;');

/** Excel reads `_x0041_` in a string as the character it names; an underscore that starts one is itself escaped. */
const cellText = (text: string): string => escapeXml(text.slice(0, MAX_CELL_TEXT).replace(/_(?=x[0-9a-fA-F]{4}_)/g, '_x005F_'));

/** At most 31 characters, none of `[]:*?/\`, no apostrophe at either end, unique without regard to case. */
export function sheetNames(names: string[]): string[] {
  const taken = new Set(['history']); // reserved by Excel
  return names.map((raw) => {
    const clean = raw.replace(NOT_XML, '').replace(/[[\]:*?/\\\t\n\r]/g, ' ').trim();
    const fit = (suffix: string) => `${clean.slice(0, 31 - suffix.length).replace(/^'+|['\s]+$/g, '') || 'Sheet'}${suffix}`;
    let name = fit('');
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = fit(` (${n})`);
    taken.add(name.toLowerCase());
    return name;
  });
}

const columnName = (index: number): string => (index < 26 ? '' : columnName(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

/** Cell styles, in the order of `cellXfs` below. */
const styleOf = (money: boolean, bold: boolean): number => (money ? 1 : 0) + (bold ? 2 : 0);

function cellXml(cell: XlsxCell, ref: string, bold: boolean): string {
  if (cell === null || cell === undefined || cell === '') return '';
  const money = typeof cell === 'object';
  const value = money ? cell.money : cell;
  const style = styleOf(money, bold);
  const attrs = `r="${ref}"${style ? ` s="${style}"` : ''}`;
  if (typeof value === 'string') return `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`;
  return Number.isFinite(value) ? `<c ${attrs}><v>${value}</v></c>` : '';
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

function sheetXml({ widths = [], rows }: XlsxSheet): string {
  const cols = widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
  const data = rows
    .map((row, r) => `<row r="${r + 1}">${row.cells.map((cell, c) => cellXml(cell, `${columnName(c)}${r + 1}`, r === 0 || !!row.bold)).join('')}</row>`)
    .join('');
  return (
    `${HEAD}<worksheet xmlns="${MAIN}">` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${data}</sheetData></worksheet>`
  );
}

const stylesXml = (moneyFormat: string): string =>
  `${HEAD}<styleSheet xmlns="${MAIN}">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="${escapeXml(moneyFormat)}"/></numFmts>` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export function buildXlsx(sheets: XlsxSheet[], { moneyFormat = '#,##0.00 "₺"' }: { moneyFormat?: string } = {}): Uint8Array {
  const names = sheetNames(sheets.map((s) => s.name));
  const numbers = sheets.map((_, i) => i + 1);
  const rels = (items: [string, string][]) =>
    `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const override = (part: string, type: string) => `<Override PartName="/xl/${part}" ContentType="${TYPE}.${type}+xml"/>`;
  return zip([
    [
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>${override('workbook.xml', 'sheet.main')}${override('styles.xml', 'styles')}` +
        `${numbers.map((n) => override(`worksheets/sheet${n}.xml`, 'worksheet')).join('')}</Types>`,
    ],
    ['_rels/.rels', rels([['officeDocument', 'xl/workbook.xml']])],
    [
      'xl/workbook.xml',
      `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    ],
    ['xl/_rels/workbook.xml.rels', rels([...numbers.map((n): [string, string] => ['worksheet', `worksheets/sheet${n}.xml`]), ['styles', 'styles.xml']])],
    ['xl/styles.xml', stylesXml(moneyFormat)],
    ...sheets.map((sheet, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet)]),
  ]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Little-endian fields of 2 or 4 bytes. */
function record(fields: [2 | 4, number][]): Uint8Array {
  const out = new Uint8Array(fields.reduce((n, [size]) => n + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return out;
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A zip with stored (uncompressed) entries and UTF-8 names (flag bit 11), dated 1980-01-01 so the same input gives the same bytes. */
function zip(files: [string, string][]): Uint8Array {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [path, text] of files) {
    const name = encoder.encode(path);
    const data = encoder.encode(text);
    // version needed, flags, method, time, date, crc, sizes, name length, extra length
    const common: [2 | 4, number][] = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x21], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
    const header = record([[4, 0x04034b50], ...common]);
    local.push(header, name, data);
    central.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
    offset += header.length + name.length + data.length;
  }
  const directory = concat(central);
  const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, directory.length], [4, offset], [2, 0]]);
  return concat([...local, directory, end]);
}
