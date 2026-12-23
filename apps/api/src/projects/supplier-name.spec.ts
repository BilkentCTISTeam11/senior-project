import { describe, expect, it } from 'vitest';
import { looksPersonal, supplierKey } from './supplier-name';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md section 4): how supplier names are grouped and which are refused. */
describe('supplierKey', () => {
  it.each([
    ['İKEA', 'ikea'],
    ['IKEA', 'ikea'],
    ['Ikea', 'ikea'],
    ['ıkea', 'ikea'],
    ['ＩＫＥＡ', 'ikea'], // full-width letters (NFKC)
    ['IKEA A.Ş.', 'ikea'],
    ['Ikea a. ş.', 'ikea'],
    ['IKEA Mobilya San. ve Tic. Ltd. Şti.', 'ikea mobilya'],
    ['IKEA Mobilya SAN.TİC.LTD.ŞTİ.', 'ikea mobilya'],
    ['IKEA Mobilya Sanayi ve Ticaret Anonim Şirketi', 'ikea mobilya'],
    ['  Çınar   Ahşap ', 'cinar ahsap'],
    ["Koçtaş'ın", 'koctasin'],
    ['H&M Home', 'h m home'],
    ['Stüdyo 34', 'studyo 34'],
    ['家具屋', '家具屋'],
    ['IKEA™', 'ikea'],
    ['Örnek℠ Mobilya®', 'ornek mobilya'],
  ])('%s → %s', (name, key) => expect(supplierKey(name)).toBe(key));

  it('a name made only of company forms keeps the key from before they are dropped', () => {
    expect(supplierKey('Ticaret Ltd. Şti.')).toBe('ticaret ltd sti');
    expect(supplierKey('A.Ş.')).toBe('a s');
  });

  it('a company form inside or in front of the name stays', () => {
    expect(supplierKey('Limited Edition Mobilya')).toBe('limited edition mobilya');
    expect(supplierKey('As Halı')).toBe('as hali');
  });

  it('is null when no letter or digit is left', () => {
    expect(supplierKey('!!! ---')).toBeNull();
  });

  it('never grows past what the column holds, and never splits a character', () => {
    const key = supplierKey('ﷺ'.repeat(120))!; // one character that NFKC turns into 18
    expect([...key].length).toBeLessThanOrEqual(200);
    expect(key).not.toMatch(/\p{Cs}/u); // no half of a surrogate pair
    expect(supplierKey('𝐀'.repeat(120))).toBe('a'.repeat(120));
  });
});

describe('looksPersonal', () => {
  it.each(['ayse@example.test', 'Ayşe (ayse@example.test)', '0555 000 00 01', '+90 (555) 000-00-01', 'Ali Usta 05550000001', '０５５５ ０００ ００ ０１', '444 0 555', '0555*000*00*01', '0555_000_00_01', '0555 – 000 – 00 – 01', '0555•000•0001', '٠٥٥٥ ٠٠٠ ٠٠ ٠١',
    'ayse @ example.test', 'ayse＠example.test', 'ayse @ example . test', '7/24 0555 000 00 01', '1923-2023-1950'])(
    'refuses %s',
    (name) => expect(looksPersonal(name)).toBe(true),
  );
  it.each(['IKEA', 'Mobilya @ Home', 'Studio 1984', 'Depo 24/7', '1001 Halı 2026', '1923-2023', 'Kuruluş 1923 – 2023', '7/24 1001 Ev'])('accepts %s', (name) => expect(looksPersonal(name)).toBe(false));
});
