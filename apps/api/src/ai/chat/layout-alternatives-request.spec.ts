import { describe, expect, it } from 'vitest';
import { BASE_SCENE, PRODUCTS, ROOM } from '../layout-alternatives/__fixtures__/alternatives-world';
import { resolveLayoutRequest, type LayoutRequestIntent } from './layout-alternatives-request';

const base = { scope: 'whole-room' as const, unsupported: [] as string[], preference: null };
const resolve = (intent: LayoutRequestIntent, text: string) => resolveLayoutRequest(intent, text, ROOM, BASE_SCENE, PRODUCTS, []);

describe('FIX-01 P2b.3: a scope and protected items stated in the same message are accepted without a clarification', () => {
  it('E1: a plain "tidy the room" request (comma, imperative) is a whole-room scope', () => {
    const text = 'Oda çok dağınık görünüyor, toparla';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [] }, text)).toEqual([]);
  });
  it('E6: the scope quote may span the whole message; the keep quote inside it protects the sofa', () => {
    const text = 'Farklı yerleşimler göster ama kanepe yerinde kalsın';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [{ category: 'kanepe', selector: 'only', quote: 'kanepe yerinde kalsın' }] }, text)).toEqual(['sofa']);
  });
  it('E12: same in English, with a comma between scope and keep', () => {
    const text = 'Suggest a better layout, keep the TV where it is';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [{ category: 'tv-unitesi', selector: 'only', quote: 'keep the TV where it is' }] }, text)).toEqual(['unit']);
  });
  it('the already-accepted shape (separate quotes) still resolves', () => {
    const text = 'Farklı yerleşimler göster ama kanepe yerinde kalsın';
    expect(resolve({ ...base, scopeQuote: 'Farklı yerleşimler göster ama', keepTargets: [{ category: 'kanepe', selector: 'only', quote: 'kanepe yerinde kalsın' }] }, text)).toEqual(['sofa']);
  });
  it('a named item that is not in the design still asks (undefined), never guesses', () => {
    const text = 'Farklı yerleşimler göster ama piyano yerinde kalsın';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [{ category: 'piyano', selector: 'only', quote: 'piyano yerinde kalsın' }] }, text)).toBeUndefined();
  });
  it('a specific movement inside the scope quote is still refused (not a whole-room request)', () => {
    const text = 'Kanepeyi pencereye yaklaştır';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [] }, text)).toBeUndefined();
  });
  it('"and" still adds a second request: not a plain whole-room scope', () => {
    const text = 'Odayı toparla ve duvarları boya';
    expect(resolve({ ...base, scopeQuote: text, keepTargets: [] }, text)).toBeUndefined();
  });
  it.each(['Odayı toparla, duvarları maviye boya', 'Tidy the room, paint the walls blue', 'Odayı toparla, halı ekle', 'Odayı düzenle, bütçe 5000 TL olsun'])(
    'a comma-joined second action is not silently dropped: %s still asks', (text) => {
      expect(resolve({ ...base, scopeQuote: text, keepTargets: [] }, text)).toBeUndefined();
    });
  it('the plain state + whole-room verb pair is accepted in English and in either order', () => {
    for (const text of ['The room looks messy, tidy it up', 'Tidy up, the room feels cluttered']) expect(resolve({ ...base, scopeQuote: text, keepTargets: [] }, text), text).toEqual([]);
  });
});
