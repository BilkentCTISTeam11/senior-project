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
