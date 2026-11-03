import { describe, expect, it } from 'vitest';
import { clampAtWord, designerNoteText, hasContactLike, promptText, safeNote, sanitizeStats, stripContactLike, unmetOf } from './sanitize';

describe('contact-like text', () => {
  it.each([
    'Bizi ara 0532 123 45 67', '+90 532 123 45 67', 'mail info@firma.com.tr', 'https://shop.example.com/x', 'www.sofa.com', 'sofa.com.tr/indirim',
    'bize @firma_x yaz', '5321234567', '0 (212) 555 12 34',
  ])('detects and strips %s', (text) => {
    expect(hasContactLike(text)).toBe(true);
    expect(hasContactLike(stripContactLike(text))).toBe(false);
  });
  it.each(['Kanepe 3+2 160x200 cm', 'Rustik meşe sehpa 120 cm', 'Model 2024', 'Yumuşak, rahat ve şık'])('leaves %s alone', (text) => {
    expect(hasContactLike(text)).toBe(false);
    expect(stripContactLike(text)).toBe(text);
  });
  it('safeNote keeps clean Turkish text and nulls anything contact-like or empty, counting only', () => {
    expect(safeNote('Renk uyumu çok iyi', 80)).toBe('Renk uyumu çok iyi');
    expect(safeNote('Ara: 0532 123 45 67', 80)).toBeNull();
    expect(safeNote('bkz https://x.com/a', 80)).toBeNull();
    expect(safeNote('yaz @shop', 80)).toBeNull();
    expect(safeNote('a@b.co', 80)).toBeNull();
    expect(safeNote('   ', 80)).toBeNull();
    expect(safeNote(undefined, 80)).toBeNull();
    expect(safeNote('x'.repeat(200), 80)).toHaveLength(80);
  });
  it('promptText strips vendor contact text and format characters before a prompt', () => {
    expect(promptText('Kanepe​  Pro www.satis.com 0532 123 45 67', 120)).toBe('Kanepe Pro');
    expect(promptText('a'.repeat(300), 120)).toHaveLength(120);
  });
});

describe('AI-07 E6e unmetOf', () => {
  const of = (unmet: string[], planned: string[] = []) => unmetOf({ unmet }, planned);
  it('drops URLs, e-mails, phone numbers and handles, and counts the drops', () => {
    const before = { ...sanitizeStats };
    expect(of(['piyano', 'bkz https://x.com/a', 'a@b.co', 'ara 0532 123 45 67', 'yaz @shop', 'www.sofa.com'])).toEqual(['piyano']);
    // Each drop is counted once, in its own counter (review item 5).
    expect(sanitizeStats.unmetDropped - before.unmetDropped).toBe(5);
    expect(sanitizeStats.notesDropped).toBe(before.notesDropped);
  });
  it('rejects markup and other characters outside the allowlist', () => {
    expect(of(['<script>alert(1)</script>', '<b>x</b>', 'piyano: büyük', '"tırnak"', '-başta tire', 'kuyruklu piyano (siyah)', "çocuk odası için tavan & duvar"]))
      .toEqual(['kuyruklu piyano (siyah)', 'çocuk odası için tavan & duvar']);
  });
  it('removes case-insensitive duplicates and an entry naming a planned category (slug or Turkish name)', () => {
    expect(of(['Piyano', 'piyano', 'İKLİM', 'iklim', 'Kanepe', 'kanepe', 'Halı'], ['kanepe', 'hali'])).toEqual(['Piyano', 'İKLİM']);
  });
  it('accepts six and keeps the first five; clamps to 60 characters; null brief gives []', () => {
    expect(of(['a1', 'b2', 'c3', 'd4', 'e5', 'f6'])).toEqual(['a1', 'b2', 'c3', 'd4', 'e5']);
    expect(of(['x'.repeat(80)])[0]).toHaveLength(60);
    expect(unmetOf(null, [])).toEqual([]);
    expect(unmetOf({}, [])).toEqual([]);
  });
});

describe('AI-15 designerNoteText', () => {
  it.each([
    'Kapı önünde en az 90 cm geçiş bırakın.', 'Keep 1.2 m between the sofa and the TV unit.', 'Halı kanepenin %60\'ını kaplasın.',
    'Pencere duvarını açık tutun, ışık 2700K sıcak beyaz olsun.', 'Use two wall lights on the bed wall.',
  ])('keeps %s', (text) => {
    expect(designerNoteText(text, 160)).toBe(text);
  });
  it.each([
    'Bütçeye 2.500 TL bir lambader ekleyin.', 'Add a lamp for about $40.', 'A 1500 TRY rug would help.', '12.000 liralık halı alın.',
    '₺900 altında bir puf yeterli.', 'a1 kanepeyi o2 penceresinden uzaklaştırın.', 'z-centre alanını boş bırakın.', 'Duvar 2 boyunca raf ekleyin.',
    'Ürün 0190f1a2-7c3b-7d4e-8f00-1234567890ab çok iyi.', 'bkz www.mobilya.com', 'Ara 0532 123 45 67',
    'COOL_WHITE aydınlatma yüzeyleri serin gösterir.',
  ])('drops %s and counts it', (text) => {
    const before = sanitizeStats.designerNotesDropped;
    expect(designerNoteText(text, 160)).toBeNull();
    expect(sanitizeStats.designerNotesDropped).toBe(before + 1);
  });
  // AI-16 F1: suffixed currency words, codes running on into a letter, and the code-first form.
  it.each([
    '500 liralık bir puf yeterli.', '40 dolarlık lamba alın.', "30 euro'luk vazo.", '30 avroluk vazo.', '500 Türk lirası bir halı.',
    '500TL’lik bir halı.', '500 YTL yeter.', 'TL 500 ile bir puf alın.', 'EUR 40 lamp.', 'USD 40 lamp.',
    '1500 tl, uygun.',
  ])('F1 drops the currency form %s', (text) => {
    expect(designerNoteText(text, 160)).toBeNull();
  });
  // AI-16 F2: measures and socket bases stay; a bare alias-like E27 and a real phone number still drop.
  it.each([
    'Işık rengi 2700-3000 K arası sıcak beyaz olsun.', 'Akşam için 2.700 K ışık seçin.', 'E27 duylu bir sarkıt ekleyin.',
    'Tavana 60 W eşdeğeri sıcak bir ampul yeter.', 'Halı 160-230 cm olsun.', 'Try 2 wall lights on the bed wall.',
    'Pencere önünde 1,2-1,5 m boşluk bırakın.', '2700-3000 K', '2.700 K', 'Işık 2700–3000 K, 60 W yeter.',
  ])('F2 keeps %s', (text) => {
    expect(designerNoteText(text, 160)).toBe(text);
  });
  it.each([
    'E27 ile ışığı artırın.', 'Ara 0532 123 45 67 m', '2700 3000 4000 numaralı ürün.',
    // Review fix 2: a dashed phone number ending in a unit-like letter, and upper-case Turkish currency words.
    'Ara 0532-123-4567 m', 'Ara 0532-1234567 K', '500 LİRA bir puf.', '500 TÜRK LİRASI bir halı.', '500 LİRALIK halı.',
  ])('F2 still drops %s', (text) => {
    expect(designerNoteText(text, 160)).toBeNull();
  });
  it('a numbered wall with a length is not an id', () => {
    expect(designerNoteText('Wall 3 m long: keep it clear.', 160)).toBe('Wall 3 m long: keep it clear.');
  });
  it('truncates at a word instead of rejecting, and ignores empty input without counting', () => {
    const long = 'Sıcak beyaz ışık ve açık tonlu duvarlar '.repeat(8).trim();
    const out = designerNoteText(long, 160)!;
    expect(Array.from(out).length).toBeLessThanOrEqual(160);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/\s…$/);
    const before = sanitizeStats.designerNotesDropped;
    expect(designerNoteText('   ', 160)).toBeNull();
    expect(designerNoteText(undefined, 160)).toBeNull();
    expect(sanitizeStats.designerNotesDropped).toBe(before);
    expect(clampAtWord('kısa', 160)).toBe('kısa');
  });
});
