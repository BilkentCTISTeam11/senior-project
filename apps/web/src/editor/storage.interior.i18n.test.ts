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

/** CV3-09m: a module is a "bölüm", a bay a "sütun"; "bölme" (same root as "bölüm") is no longer used in storage copy. */
describe('storage vocabulary (tr)', () => {
  it('has no "bölme" in editor.storage.*', async () => {
    const tr = (await import('../i18n/locales/tr.json')).default as { editor: { storage: unknown } };
    const hits: string[] = [];
    const walk = (o: unknown, path: string) => {
      if (typeof o === 'string') {
        if (/bölme/i.test(o)) hits.push(`${path}: ${o}`);
      } else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    walk(tr.editor.storage, 'editor.storage');
    expect(hits).toEqual([]);
  });
});
