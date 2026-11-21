import { describe, expect, it } from 'vitest';
import { testI18n } from '../test-i18n';
import { modularCopy, modularCopyKey, showsHeight, STORAGE_COPY_KEYS } from './modularCopy';

/** MOD-9c: the sofa wording as shipped before 9c (byte-identical), and the storage wording of the same keys. */
const SOFA_TR: Record<string, string> = {
  'configurator.loading': 'Kanepe yükleniyor…',
  'configurator.finish.group': 'Renk (tüm kanepe)',
  'configurator.canvas.alt': 'Kanepe önizlemesi. Ölçüler: {{dimensions}}. Modüller: {{modules}}.',
  'configurator.canvas.altNoSize': 'Kanepe önizlemesi. Modüller: {{modules}}.',
  'editor.modular.lastModule': 'Son modül çıkarılamaz. Kanepeyi sil.',
  'editor.modular.toolbar': 'Kanepe araçları',
  'editor.modular.toolbarHint': 'Ok tuşları: kanepeyi 5 cm kaydır. R: 15° döndür.',
  'editor.modular.deleteTitle': 'Kanepeden ne silinsin?',
  'editor.modular.deleteBody': 'Bir modülü çıkarabilir ya da tüm kanepeyi silebilirsin.',
  'editor.modular.deleteGroupGuests': 'Kanepenin üstündeki {{count}} ürün de kalkar.',
  'editor.modular.removeGroup': 'Kanepeyi sil',
  'editor.modular.sheetTitle': 'Kanepe yapılandırıcı',
  'editor.modular.sheetUnavailable': 'Bu kanepe sistemi şu an açılamıyor.',
  'editor.modular.failed': 'Kanepe yerleştirilemedi. Yeniden dene.',
  'placement.systemSofa': '{{system}} kanepe',
  'placement.sofa': 'Modüler kanepe',
};
const SOFA_EN: Record<string, string> = {
  'configurator.loading': 'Loading the sofa…',
  'configurator.finish.group': 'Colour (whole sofa)',
  'editor.modular.removeGroup': 'Delete sofa',
  'editor.modular.sheetTitle': 'Sofa configurator',
  'placement.systemSofa': '{{system}} sofa',
  'placement.sofa': 'modular sofa',
};

const raw = { skipInterpolation: true } as const;

describe('MOD-9c modularCopy', () => {
  it('keeps every sofa key (and an unknown kind) on the original key', () => {
    for (const key of STORAGE_COPY_KEYS) {
      expect(modularCopyKey(key, 'SOFA')).toBe(key);
      expect(modularCopyKey(key, undefined)).toBe(key);
      expect(modularCopyKey(key, null)).toBe(key);
    }
    expect(modularCopy('STORAGE')('editor.modular.close')).toBe('editor.modular.close');
    expect(modularCopy('STORAGE')('editor.modular.removeGroup')).toBe('modularStorage.editor.modular.removeGroup');
  });

  it('the sofa copy is byte-identical to the shipped wording (tr and en)', async () => {
    const tr = await testI18n('tr');
    const en = await testI18n('en');
    expect(Object.keys(SOFA_TR).sort()).toEqual([...STORAGE_COPY_KEYS].sort());
    for (const [key, text] of Object.entries(SOFA_TR)) expect(tr.t(modularCopyKey(key, 'SOFA'), raw)).toBe(text);
    for (const [key, text] of Object.entries(SOFA_EN)) expect(en.t(modularCopyKey(key, 'SOFA'), raw)).toBe(text);
  });

  it('has the storage wording for every key in both locales, with the same placeholders', async () => {
    for (const lng of ['tr', 'en'] as const) {
      const i18n = await testI18n(lng);
      for (const key of STORAGE_COPY_KEYS) {
        const storageKey = modularCopyKey(key, 'STORAGE');
        expect(i18n.exists(storageKey, { lng, fallbackLng: false }), `${lng} ${storageKey}`).toBe(true);
        const holes = (s: string) => [...s.matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort();
        expect(holes(i18n.t(storageKey, raw))).toEqual(holes(i18n.t(key, raw)));
        if (lng === 'tr') expect(i18n.t(storageKey, raw)).not.toMatch(/kanepe|koltuk|puf/i);
        else expect(i18n.t(storageKey, raw)).not.toMatch(/sofa|ottoman/i);
      }
    }
  });

  it('reads the storage wording the owner named', async () => {
    const tr = await testI18n('tr');
    const s = modularCopy('STORAGE');
    expect(tr.t(s('editor.modular.removeGroup'))).toBe('Raf sistemini sil');
    expect(tr.t(s('configurator.finish.group'))).toBe('Renk (tüm raf sistemi)');
    expect(tr.t('placement.chooseComposition', { name: tr.t(s('placement.systemSofa'), { system: 'Iris CX' }), count: 3 })).toBe('Iris CX raf sistemi (3 modül) için bir oda seç');
    expect(tr.t('placement.chooseComposition', { name: tr.t(s('placement.sofa')), count: 2 })).toBe('Modüler raf sistemi (2 modül) için bir oda seç');
  });

  it('shows the height (W × D × H) for STORAGE only', () => {
    expect(showsHeight('STORAGE')).toBe(true);
    expect(showsHeight('SOFA')).toBe(false);
    expect(showsHeight(undefined)).toBe(false);
  });
});
