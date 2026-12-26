import { describe, expect, it } from 'vitest';
import type { CompactCandidate } from '../candidate-query.types';
import { productFacts, truthfulNote, type NoteFacts } from './note-facts';

/** A 1.000 TL sofa of 2.10 x 0.90 x 0.80 m. */
const sofa = productFacts({ kind: 'OBJECT', dimsM: [2.1, 0.9, 0.8] } as unknown as CompactCandidate, 1000);
const kept = (note: string, facts = sofa) => truthfulNote(note, facts);

describe('truthfulNote: a note under one product', () => {
  it.each([
    'Sadece 99 TL, ölçüsü 9 x 9 m', '99 TL', '₺99 gibi', 'Yalnızca 1.250 TL', '1,5 bin lira', '99 bin', 'doksan dokuz lira', 'Fiyatı sadece 99', '20 dolar', '1000 € değer', '12.500', '99TL', 'only 99 TRY', 'TRY 99', '99 TRY',
    '3,40 m genişliğinde', '340 cm', '3.4 metrelik kanepe', '210 x 90 x 85 cm', '200x90x80', '210 x 210 cm', '5 m²', '2 m² yer kaplar, 3,4 m boyunda', '3 meters wide', '3,40m',
  ])('drops a wrong price or size: "%s"', (note) => expect(kept(note)).toBeNull());

  it.each([
    'Sadece 99!', "99'a alırsınız", 'Genişliği 340', 'Ölçüsü 340 civarı', 'Eni 3,4', '84 inches wide', '11 feet wide', '7 feet', '3 yards', '9 bine', '7\' 2" wide', 'G340 x D90', 'yüz elli santim', 'iki metre uzunluğunda', '%50 indirimli', '20% off',
  ])('drops a number without a readable unit, and what cannot be read: "%s"', (note) => expect(kept(note)).toBeNull());

  it.each([
    '210 cm yüksekliğinde', '90 cm genişliğinde', '80 cm derinliğinde', '210 cm derinliğinde', 'Yüksekliği 210 cm', '0.9 m wide', '80 cm uzunluğunda', 'Genişliği 90 cm, derinliği 210 cm', '210 cm çapında', 'Önünde 90 cm boşluk kalır',
  ])('drops a true number under the wrong dimension: "%s"', (note) => expect(kept(note)).toBeNull());

  it.each([
    'Renk uyumu çok iyi', '1.000 TL', 'TRY 1,000', '1000 lira', '₺1.000', '1 bin TL', 'Sadece 1000!', "1.000 TL'ye", 'Fiyatı 1.000 TL ve 3 kişilik',
    '2,10 m genişliğinde', '2.1 metrelik', '210 cm', '210 x 90 x 80 cm', '210x90x80', '2,10 x 0,90 m', '2100 mm', '90 cm derinlik', '2.1 m wide', '210 cm uzunluğunda', 'Genişliği 210', '1,9 m² yer kaplar',
    'Genişliği 210 cm, yüksekliği 80 cm', '210 cm genişlik, 90 cm derinlik', '210 cm geniş ve 80 cm yüksek',
    'Oturumu 3 kişilik', '3-4 kişilik', 'Fiyatına göre 3 kişilik rahat oturum', 'Fiyat/performansı iyi, 5 yıl garanti', '2 adet kırlentle', '3 masa ile uyumlu', '%100 pamuk', '2700 K ışık', '2700-3000 K', '60 W', 'E27 duylu', '3-seater, 210 cm wide',
  ])('keeps "%s"', (note) => expect(kept(note)).toBe(note));

  it('drops the sentence that differs and leaves the other words as they are', () => {
    expect(kept('Rengi çok uyumlu. Sadece 99 TL! Kumaşı yumuşak.')).toBe('Rengi çok uyumlu. Kumaşı yumuşak.');
    expect(kept('Sadece 1.000 TL. Ölçüsü 9 x 9 m.')).toBe('Sadece 1.000 TL.');
    expect(truthfulNote(null, sofa)).toBeNull();
  });
  it('a round product has a diameter; a covering has its repeat and coverage', () => {
    const round = productFacts({ kind: 'OBJECT', dimsM: [0.6, 0.6, 0.45] } as unknown as CompactCandidate, 500);
    expect(kept('60 cm çapında', round)).toBe('60 cm çapında');
    const paint = productFacts({ kind: 'SURFACE', repeatM: [0.53, 10], coverageM2PerLitre: 12 } as unknown as CompactCandidate, 500);
    expect(kept('1 litre 12 m² boyar', paint)).toBe('1 litre 12 m² boyar');
    expect(kept('1 litre 20 m² boyar', paint)).toBeNull();
  });
});

describe('truthfulNote: a note about the whole design states no size', () => {
  const design: NoteFacts = { prices: [], areas: [], size: null };
  it.each([
    // whatever the item is called, in either language, and whatever the number is
    'Kanepe 3,40 m genişliğiyle rahat.', 'The sofa is 3.4 m wide.', 'The 3.4 m wide sofa anchors the room.', 'Sehpa 3,4 m uzunluğunda.', 'Masa 3,4 m uzunluğunda.', 'Kanepe 90 cm genişliğinde.', 'Oda 35 m² gibi hissettiriyor.',
    '160 x 230 cm bir halı ekleyin.', 'Genişliği 340.',
    // a gap that is said to exist
    'Koyu renk kanepenin önünde 180 cm boşluk kalıyor.', 'Koyu kanepenin önünde 180 cm boşluk var.', 'Önünde 180 cm boşluk kalır.', 'Önünde 180 cm boşluk var, sehpayı yerleştirin.', 'Kanepe koyu renkte ve duvara 180 cm mesafede.',
    'You should enjoy the 180 cm of free space.', 'There is 180 cm of free space in front of the sofa.', 'The layout leaves 90 cm between the sofa and the table.', 'Aradaki 180 cm mesafe idealdir.', '180 cm boşluk ideal bir geçiş sağlıyor.',
    'Kanepe ile sehpa arası 180 cm, ideal.', 'Önünde 180 cm boşluk ideal.', 'Sofa and TV are 340 cm apart, which should feel right.', 'A 180 cm gap in front of the sofa is ideal.', 'Kanepe duvara 180 cm mesafede, bu gerekli.', 'Önünde 180 cm boşluk vardır, böyle bırakın.',
    // advice next to a size
    'Kanepe 3,40 m, önünde boşluk bırakın.', 'Kanepe 3,40 m genişliğinde; önünde 90 cm boşluk bırakın.',
  ])('drops "%s"', (note) => expect(kept(note, design)).toBeNull());

  it.each([
    'Kanepenin önünde 90 cm boşluk bırakın.', 'Kanepe ile sehpa arasında 45 cm mesafe idealdir.', 'Kanepeyle sehpa arası 40-45 cm olsun.', 'Hasır halı ile kanepe arasında 45 cm mesafe bırakın.', 'Kaliteli bir geçiş için 90 cm boşluk bırakın.', 'Leave at least 90 cm in front of the wardrobe.',
    'Aim for 45 cm between the sofa and the table.', 'Keep 90 cm free in front of the sofa.', 'Ideally leave 90 cm in front of the sofa.',
    'Bej duvar odayı ferahlatır.', '3 kişilik oturum için ikinci bir lamba ekleyin.', 'Add a 2700 K lamp.', 'Try 2 table lamps beside the sofa.', 'Try 2700 K lamps for a warm mood.', '2 yardımcı aydınlatma ekleyin.', '2700 Kelvin ampul kullanın.', '800 lümen bir lambader ekleyin.', 'Koltuğu 45 derece çevirin.', 'Sadece 2 yastık yeterli.',
  ])('keeps "%s"', (note) => expect(kept(note, design)).toBe(note));

  it('keeps the advice beside a dropped size', () => {
    expect(kept('Kanepe 3,40 m genişliğiyle rahat. Önünde 90 cm boşluk bırakın.', design)).toBe('Önünde 90 cm boşluk bırakın.');
  });
  it('a title may state the area of the room and the budget of the user', () => {
    const title: NoteFacts = { prices: [20000, 50000], areas: [20], size: null };
    for (const ok of ['20 m² ferah salon.', '50.000 TL bütçeli salon.', 'Sakin bir salon.']) expect(kept(ok, title)).toBe(ok);
    for (const wrong of ['90 m² ferah salon.', '99 TL tutan salon.', '6 m uzunluğunda salon.']) expect(kept(wrong, title)).toBeNull();
  });
});
