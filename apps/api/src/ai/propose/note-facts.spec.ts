import { describe, expect, it } from 'vitest';
import { truthfulNote, type NoteFacts } from './note-facts';

/** A 1.000 TL sofa of 2.10 x 0.90 x 0.80 m. */
const sofa: NoteFacts = { prices: [1000], named: [], other: [2.1, 0.9, 0.8], areas: [1.89], advice: false };
const kept = (note: string, facts = sofa) => truthfulNote(note, facts);

describe('truthfulNote: a note under one product', () => {
  it.each([
    'Sadece 99 TL, ölçüsü 9 x 9 m', '99 TL', '₺99 gibi', 'Yalnızca 1.250 TL', '1,5 bin lira', 'doksan dokuz lira', 'Fiyatı sadece 99', '20 dolar', '1000 € değer', '12.500',
    '3,40 m genişliğinde', '340 cm', '3.4 metrelik kanepe', 'iki metre uzunluğunda', '200x90x80', '210 x 90 x 85 cm', '2 m² yer kaplar, 3,4 m boyunda', '5 m²', 'only 99 TRY', '3 meters wide',
    '99TL', '3,40m',
  ])('drops "%s"', (note) => expect(kept(note)).toBeNull());

  it.each([
    'Renk uyumu çok iyi', '1.000 TL', '1000 lira', '₺1.000', '1 bin TL', '2,10 m genişliğinde', '2.1 metrelik', '210 cm', '210 x 90 x 80 cm', '210x90x80', '2,10 x 0,90 m', '2100 mm',
    'Oturumu 3 kişilik', '3 masa ile uyumlu', '%100 pamuk', '2700 K ışık', '60 W', '1,9 m² yer kaplar', 'E27 duylu', '5 yıl garantili',
  ])('keeps "%s"', (note) => expect(kept(note)).toBe(note));

  it('drops the sentence that differs and leaves the other words as they are', () => {
    expect(kept('Rengi çok uyumlu. Sadece 99 TL! Kumaşı yumuşak.')).toBe('Rengi çok uyumlu. Kumaşı yumuşak.');
    expect(kept('Sadece 1.000 TL. Ölçüsü 9 x 9 m.')).toBe('Sadece 1.000 TL.');
  });
  it('passes null on', () => expect(kept(null as never)).toBeNull());
});

describe('truthfulNote: a note about the whole design', () => {
  /** A 4 x 5 m room with a 2.10 m sofa and a 3.40 m rug. */
  const design: NoteFacts = {
    prices: [], areas: [20], advice: true, other: [4, 5, 2.6],
    named: [{ name: 'Kanepe', lengths: [2.1, 0.9, 0.8] }, { name: 'Halı', lengths: [3.4, 2, 0.01] }, { name: 'Kitaplık', lengths: [1.2, 0.35, 2] }],
  };
  it('compares a size with the item the sentence names, not with any other', () => {
    expect(kept('Kanepe 3,40 m genişliğiyle odaya yakışıyor.', design)).toBeNull();
    expect(kept('Kanepenin 4 m genişliği yeterli.', design)).toBeNull();
    expect(kept('Kanepe 2,10 m genişliğiyle odaya yakışıyor.', design)).toBe('Kanepe 2,10 m genişliğiyle odaya yakışıyor.');
    expect(kept('Kitaplığın 1,2 m eni yeterli.', design)).toBe('Kitaplığın 1,2 m eni yeterli.');
    expect(kept('Kanepe 4 m genişliğindeki duvarı dolduruyor.', design)).toBe('Kanepe 4 m genişliğindeki duvarı dolduruyor.');
    expect(kept('The 3.4 m wide rug joins the seats.', design)).toBe('The 3.4 m wide rug joins the seats.');
    expect(kept('Oda 20 m², 35 m² gibi hissettiriyor.', design)).toBeNull();
  });
  it('keeps advice about distances and drops a distance it claims to have measured', () => {
    for (const advice of ['Kanepenin önünde 90 cm boşluk bırakın.', 'Aplikleri 160 cm yüksekliğe asın.', 'Keep 90 cm free in front of the sofa.', 'Halıyı 20 cm öne çekin.', 'En az 80 cm geçiş olmalı.']) expect(kept(advice, design)).toBe(advice);
    expect(kept('Önünde 180 cm boşluk kalır.', design)).toBeNull();
    expect(kept('Kanepe 3,40 m genişliğinde; önünde 90 cm boşluk bırakın.', design)).toBeNull();
    expect(kept('Kanepe 3,40 m genişliğiyle rahat. Önünde 90 cm boşluk bırakın.', design)).toBe('Önünde 90 cm boşluk bırakın.');
  });
});
