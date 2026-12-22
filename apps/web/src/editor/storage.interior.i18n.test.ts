import { describe, expect, it } from 'vitest';
import { testI18n } from '../test-i18n';
import { STORAGE_REFUSAL_REASONS } from './kitchenLook';
import { BAY_PRESETS, INTERIOR_REFUSALS } from './storageInterior';

/** CV3-09i: every engine reason and every editor refusal has a Turkish and an English text. */
describe.each(['tr', 'en'] as const)('interior texts (%s)', (lang) => {
  it('has the engine reasons, the editor refusals, the presets and the STORAGE_FRONT_BLOCKED text', async () => {
    const i18n = await testI18n(lang);
    for (const r of STORAGE_REFUSAL_REASONS) expect(i18n.exists(`editor.storage.interior.reason.${r}`), r).toBe(true);
    for (const r of INTERIOR_REFUSALS) expect(i18n.exists(`editor.storage.interior.refuse.${r}`), r).toBe(true);
    for (const p of BAY_PRESETS) expect(i18n.exists(`editor.storage.interior.presets.${p}`), p).toBe(true);
    expect(i18n.exists('editor.issues.STORAGE_FRONT_BLOCKED')).toBe(true);
    for (const k of ['interior-shape', 'zone-front', 'zone-height', 'zone-count', 'zone-kind']) {
      expect(i18n.t(`editor.storage.interior.reason.${k}`)).not.toMatch(/\{\{|editor\.storage/);
    }
  });
});

/** CV3-09m: a module is a "bölüm", a bay a "sütun"; "bölme" (same root as "bölüm") is no longer used in storage copy, nor "dizi", "modül" or "kanat". */
describe('storage vocabulary (tr)', () => {
  const strings = async () => {
    const tr = (await import('../i18n/locales/tr.json')).default as { editor: { storage: unknown } };
    const all: [string, string][] = [];
    const walk = (o: unknown, path: string) => {
      if (typeof o === 'string') all.push([path, o]);
      else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    walk(tr.editor.storage, 'editor.storage');
    return all;
  };
  const hits = async (re: RegExp) => (await strings()).filter(([, v]) => re.test(v)).map(([p, v]) => `${p}: ${v}`);

  it('has no "bölme" in editor.storage.*', async () => {
    expect(await hits(/bölme/i)).toEqual([]);
  });
  it('has no "bölme" in the hub storage cards and group (editor.customDesign)', async () => {
    const tr = (await import('../i18n/locales/tr.json')).default as { editor: { customDesign: { group: { storage: string }; card: Record<string, { title: string; body: string }> } } };
    const cd = tr.editor.customDesign;
    const texts = [cd.group.storage, ...['wardrobe', 'bookcase', 'tv', 'vestiyer'].flatMap((k) => [cd.card[k]!.title, cd.card[k]!.body])];
    expect(texts.filter((t) => /bölme/i.test(t))).toEqual([]);
    expect(cd.card.tv!.body).toContain('açık raflı');
  });
  it('addresses the user as "sen" in the storage refusals (no "-ın/-in" imperatives)', async () => {
    expect(await hits(/(daraltın|ekleyin|bölün|seçin|girin|azaltın|artırın|düşürün|deneyin|kaldırın|yapın|kullanın)/i)).toEqual([]);
  });
  it('has no "dizi", "modül" or "kanat" in editor.storage.*', async () => {
    expect(await hits(/\b(dizi|modül|kanat)/i)).toEqual([]);
  });
  it('uses the renamed words: Yatay böl / Dikey böl, Kapaksız, Üst dolap, Çerçeveli', async () => {
    const tr = (await import('../i18n/locales/tr.json')).default as { editor: { storage: { interior: { addZone: string; bay: { split: string }; front: { OPEN: string } }; row: { topBox: string }; option: { frontStyle: { shaker: string } }; summary?: unknown } } };
    const s = tr.editor.storage;
    expect(s.interior.addZone).toBe('Yatay böl');
    expect(s.interior.bay.split).toBe('Dikey böl');
    expect(s.interior.front.OPEN).toBe('Kapaksız');
    expect(s.row.topBox).toBe('Üst dolap');
    expect(s.option.frontStyle.shaker).toBe('Çerçeveli');
    expect(s.summary).toBeUndefined();
  });
});
