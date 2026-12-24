import { describe, expect, it } from 'vitest';
import { buildXlsx, crc32, sheetNames } from './xlsx';
import { unzipStored } from './xlsx.testkit';

const workbook = () =>
  buildXlsx([
    {
      name: 'İş: liste',
      widths: [30, 12],
      rows: [
        { cells: ['Ad', 'Tutar'] },
        { cells: ['İ ı ş ğ ç ö ü & <b> "x"\u0001\uD800', { money: 1234.56 }] },
        { cells: ['=1+1', 2.5] },
        { cells: ['_x0041_', null] },
        { bold: true, cells: ['Toplam', { money: 1237.06 }] },
      ],
    },
  ]);

describe('xlsx writer (task 74)', () => {
  it('stores every part with its CRC and UTF-8 name', () => {
    const parts = unzipStored(workbook());
    expect([...parts.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('keeps text as text, numbers as numbers, and the header in view', () => {
    const sheet = unzipStored(workbook()).get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('>İ ı ş ğ ç ö ü &amp; &lt;b&gt; &quot;x&quot;</t>');
    expect(sheet).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=1+1</t>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<c r="B3"><v>2.5</v></c>');
    expect(sheet).toContain('<c r="B2" s="1"><v>1234.56</v></c>');
    expect(sheet).toContain('<c r="B5" s="3"><v>1237.06</v></c>');
    expect(sheet).toContain('_x005F_x0041_');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<col min="1" max="1" width="30" customWidth="1"/>');
  });

  it('makes sheet names Excel accepts', () => {
    const long = 'x'.repeat(40);
    expect(sheetNames(['a/b:c*d?e[f]g\\h', long, long.toUpperCase(), '', "'q'", 'History'])).toEqual([
      'a b c d e f g h', 'x'.repeat(31), `${'X'.repeat(27)} (2)`, 'Sheet', 'q', 'History (2)',
    ]);
  });
});
