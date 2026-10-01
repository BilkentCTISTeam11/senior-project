import { describe, expect, it } from 'vitest';
import { normalizeKey, parseCsv, parseNumber } from './csv';

describe('parseCsv', () => {
  it('reads quoted fields, doubled quotes and CRLF', () => {
    const out = parseCsv('name,sku\r\n"Luna, modüler ""koltuk""",LUN-1\r\n');
    expect(out.headers).toEqual(['name', 'sku']);
    expect(out.rows).toEqual([['Luna, modüler "koltuk"', 'LUN-1']]);
  });

  it('detects the semicolon delimiter and strips a BOM', () => {
    const out = parseCsv('\uFEFFÜrün adı;Fiyat\nKoltuk;1.250,50\n');
    expect(out.delimiter).toBe(';');
    expect(out.headers).toEqual(['Ürün adı', 'Fiyat']);
    expect(out.rows).toEqual([['Koltuk', '1.250,50']]);
  });

  it('keeps multi-line quoted fields and skips blank lines', () => {
    const out = parseCsv('a,b\n\n"x\ny",z\n');
    expect(out.rows).toEqual([['x\ny', 'z']]);
  });

  it('rejects an unterminated quote', () => {
    expect(() => parseCsv('a,b\n"open,1')).toThrow('UNTERMINATED_QUOTE');
  });
});

describe('parseNumber and normalizeKey', () => {
  it('parses Turkish and plain numbers', () => {
    expect(parseNumber('1.234,5')).toBe(1234.5);
    expect(parseNumber('₺42.900')).toBe(42900);
    expect(parseNumber('12.5')).toBe(12.5);
    expect(parseNumber('12')).toBe(12);
    expect(parseNumber('abc')).toBeNaN();
    expect(parseNumber('')).toBeNaN();
  });

  it('normalises Turkish headers', () => {
    expect(normalizeKey('Ürün kodu (SKU)')).toBe('urunkodusku');
    expect(normalizeKey('İLÇE')).toBe('ilce');
  });
});
