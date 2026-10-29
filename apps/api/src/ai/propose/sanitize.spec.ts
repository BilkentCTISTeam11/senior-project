import { describe, expect, it } from 'vitest';
import { hasContactLike, promptText, safeNote, stripContactLike } from './sanitize';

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
