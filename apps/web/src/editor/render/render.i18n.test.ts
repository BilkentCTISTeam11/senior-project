import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { RENDER_CAPABILITY_REASONS } from './gpuCapability';
import { RENDER_REFUSALS } from './buildRenderScene';

/** LV-8i-1d: the `render.*` texts exist in both languages with the same keys and placeholders, and cover every reason code the code can produce. */
type Tree = { [key: string]: string | Tree };
function leaves(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((out, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? { ...out, [path]: value } : { ...out, ...leaves(value, path) };
  }, {});
}
const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
const a = leaves((en as unknown as { render: Tree }).render);
const b = leaves((tr as unknown as { render: Tree }).render);

describe('render locale parity', () => {
  it('has the same keys in tr and en', () => {
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
    expect(Object.keys(a).length).toBeGreaterThan(40);
  });

  it('has no empty text and the same placeholders per key', () => {
    for (const [key, text] of Object.entries(a)) {
      expect(text.trim(), `en ${key}`).not.toBe('');
      expect(b[key]?.trim() ?? '', `tr ${key}`).not.toBe('');
      expect(placeholders(b[key]!), key).toEqual(placeholders(text));
    }
  });

  it('has a text for every capability reason, camera refusal and failure code', () => {
    const keys = new Set(Object.keys(a));
    for (const reason of RENDER_CAPABILITY_REASONS) expect(keys.has(`reasons.${reason}`), reason).toBe(true);
    for (const refusal of [...RENDER_REFUSALS, 'NO_SOURCE', 'NO_ROOM', 'TOO_LARGE', 'CAMERA_NOT_READY']) expect(keys.has(`refusals.${refusal}`), refusal).toBe(true);
    for (const failure of ['DEVICE_LOST', 'GPU_ERROR', 'LOAD_FAILED', 'BUILD_FAILED', 'READBACK_FAILED', 'PREPARE_FAILED']) expect(keys.has(`failures.${failure}`), failure).toBe(true);
    for (const phase of ['preparing', 'building', 'accumulating', 'denoising', 'done', 'cancelled', 'failed']) expect(keys.has(`phase.${phase}`), phase).toBe(true);
  });

  // Parity alone passes when a key is missing in both files, so the keys written in this folder's code are looked up too.
  it('has a text in both languages for every literal key this folder uses', () => {
    const files = readdirSync(__dirname).filter((name) => /\.tsx?$/.test(name) && !/\.(test|testkit)\./.test(name));
    const used = new Set(files.flatMap((name) => [...readFileSync(join(__dirname, name), 'utf8').matchAll(/'((?:render|editor|common)(?:\.\w+)+)'/g)].map((m) => m[1]!)));
    expect(used).toContain('render.title');
    const textAt = (tree: unknown, key: string) => key.split('.').reduce<unknown>((node, part) => (node as Tree | undefined)?.[part], tree);
    const missing = (tree: unknown) => [...used].filter((key) => typeof textAt(tree, key) !== 'string');
    expect({ tr: missing(tr), en: missing(en) }).toEqual({ tr: [], en: [] });
  });

  it('says the texts the owner asked for, word for word', () => {
    expect(b['unsupportedTitle']).toBe('Bu cihazda render yapılamıyor');
    expect(b['refusals.CAMERA_OUTSIDE']).toBe('Render için odanın içinden bir bakış seçin');
    expect(b['notes.estimated']).toBe('Işık değerleri tahminidir');
    expect(b['notes.dark']).toBe('Hiç ışık açık değil');
    expect(b['notes.recess']).toContain('tezgâh oyuğu çizilmedi');
    expect(b['notes.interiorDoors']).toBe('İç kapılardan gelen ışık gün ışığı sayıldı');
    for (const key of ['stopping', 'hiddenTab', 'loadingView', 'openFailed']) expect(b[key], key).toBeTruthy();
    expect(Object.keys(a)).not.toContain('menuHint');
    expect(a['refusals.CAMERA_OUTSIDE']).toMatch(/\.$/);
    for (const key of ['stop', 'save', 'share', 'close', 'brightness']) expect(b[key]).toBe({ stop: 'Durdur', save: 'Kaydet', share: 'Paylaş', close: 'Kapat', brightness: 'Parlaklık' }[key]);
  });
});
