import { describe, expect, it } from 'vitest';
import { type RoomOpening, type RoomStructure } from '@keyif/scene-schema';
import i18next from 'i18next';
import { ApiError } from '../api/client';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { AI_TEXT_MAX, AI_TEXT_MIN, aiDraftError, aiOpeningId, currentStructures, keepFittingAiOpenings } from './aiDraft';

const opening = (id: string, wallIndex: number, offset: number, width = 1): RoomOpening => ({
  id,
  wallIndex,
  type: 'WINDOW',
  width,
  height: 1.2,
  sillHeight: 0.9,
  offset,
  swing: 'NONE',
});
const walls = [
  { index: 0, length: 4 },
  { index: 1, length: 2 },
];

describe('keepFittingAiOpenings', () => {
  it('keeps AI openings that fit their wall, drops the ones that do not or whose wall is gone', () => {
    const list = [
      opening(aiOpeningId(0), 0, 1),
      opening(aiOpeningId(1), 0, 3.5),
      opening(aiOpeningId(2), 1, 0.5),
      opening(aiOpeningId(3), 5, 0),
    ];
    expect(keepFittingAiOpenings(list, walls).map((o) => o.id)).toEqual(['ai-open-1', 'ai-open-3']);
  });

  it('never keeps openings the user added by hand (existing reset-on-edit behaviour)', () => {
    expect(keepFittingAiOpenings([opening('opening-1', 0, 0)], walls)).toEqual([]);
  });
});

describe('currentStructures', () => {
  const column: RoomStructure = { id: 's1', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
  const polygon: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  const base = { items: [column], polygon, mode: 'quick' as const };

  it('counts structures as hidden (not silently lost) in another mode or on an unclosed room', () => {
    expect(currentStructures(base, 'freeform', polygon, [])).toEqual({ items: [], dropped: 0, hidden: 1 });
    expect(currentStructures({ ...base, mode: 'freeform' }, 'freeform', null, [])).toEqual({
      items: [],
      dropped: 0,
      hidden: 1,
    });
  });

  it('keeps them in the mode of the draft', () => {
    expect(currentStructures(base, 'quick', polygon, [])).toEqual({ items: [column], dropped: 0, hidden: 0 });
    expect(currentStructures(null, 'quick', polygon, [])).toEqual({ items: [], dropped: 0, hidden: 0 });
  });
});

describe('room draft length copy (AI-12 F6)', () => {
  const validation = new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'x' });
  const translator = async (lng: 'tr' | 'en') => {
    const instance = i18next.createInstance();
    await instance.init({ lng, resources: { tr: { translation: tr }, en: { translation: en } }, interpolation: { escapeValue: false } });
    return instance.t.bind(instance) as (key: string, options?: Record<string, unknown>) => string;
  };

  it('the limits are 3 and 2000', () => {
    expect([AI_TEXT_MIN, AI_TEXT_MAX]).toEqual([3, 2000]);
  });

  it('VALIDATION_FAILED names the current bounds in tr and en', async () => {
    expect(aiDraftError(await translator('tr'), validation).text).toBe('Açıklama 3–2000 karakter arasında olmalı.');
    expect(aiDraftError(await translator('en'), validation).text).toBe('The description must be 3–2000 characters.');
  });

  it('rooms.ai keys and {{var}} sets match between tr and en', () => {
    const flatten = (node: unknown, prefix = ''): Record<string, string> =>
      typeof node === 'string'
        ? { [prefix]: node }
        : Object.entries(node as object).reduce((acc, [key, value]) => ({ ...acc, ...flatten(value, prefix ? `${prefix}.${key}` : key) }), {});
    const trFlat = flatten((tr as unknown as { rooms: { ai: unknown } }).rooms.ai);
    const enFlat = flatten((en as unknown as { rooms: { ai: unknown } }).rooms.ai);
    const vars = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    expect(Object.keys(enFlat).sort()).toEqual(Object.keys(trFlat).sort());
    for (const key of Object.keys(trFlat)) expect(vars(enFlat[key]!), key).toEqual(vars(trFlat[key]!));
  });
});
