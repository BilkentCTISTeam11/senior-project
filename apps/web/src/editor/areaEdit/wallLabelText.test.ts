import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createWallIndex, labelsFor } from '@keyif/scene-engine';
import type { RoomOpening } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { labelLines, makeWallLabeler } from './wallLabelText';

const FLOOR: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const op = (id: string, wallIndex: number, type: string): RoomOpening => ({ id, wallIndex, type, offset: 0.5, width: 0.9, height: 1.2, sillHeight: 0, swing: 'NONE' }) as RoomOpening;

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

describe('named distance labels in the shipped copy', () => {
  it('Turkish: "Pencere duvarından 120 cm", numbered twins, plain numbers, on a wall, on a corner', async () => {
    const i18n = await testI18n('tr');
    const t = i18n.t.bind(i18n);
    const room = { floorPolygon: FLOOR, openings: [op('w', 0, 'WINDOW'), op('d', 3, 'DOOR')] };
    const index = createWallIndex(room);
    expect(labelLines(t, labelsFor(index, [1.2, 1.2]))).toEqual(['Pencere duvarından 120 cm', 'Kapı duvarından 120 cm']);
    // on the window wall, measured along it to its nearer end: the adjacent wall there is the named one (the door wall)
    expect(labelLines(t, labelsFor(index, [1, 0]))).toEqual(['Pencere duvarında, Kapı duvarından 100 cm']);
    expect(labelLines(t, labelsFor(index, [0, 0]))[0]).toBe('Kapı duvarı ile Pencere duvarı köşesi');
    // no openings: numbers
    const plain = createWallIndex({ floorPolygon: FLOOR });
    expect(labelLines(t, labelsFor(plain, [1, 1]))).toEqual(['1. duvardan 100 cm', '4. duvardan 100 cm']);
    // two window walls: the wall number is appended
    const twins = createWallIndex({ floorPolygon: FLOOR, openings: [op('a', 0, 'WINDOW'), op('b', 2, 'WINDOW')] });
    expect(labelLines(t, labelsFor(twins, [1, 1]))[0]).toBe('Pencere duvarından (Duvar 1) 100 cm');
  });
  it('English twin and the picker labeler (one string, lines joined)', async () => {
    const i18n = await testI18n('en');
    const t = i18n.t.bind(i18n);
    const label = makeWallLabeler(t, { floorPolygon: FLOOR, openings: [op('w', 0, 'WINDOW')] });
    expect(label([1, 1])).toBe('100 cm from the window wall · 100 cm from wall 4');
  });
  it('more than 12 walls fall back to numbers only', async () => {
    const t = (await testI18n('tr')).t.bind(await testI18n('tr'));
    const n = 14;
    const poly = Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 2 * Math.PI) * 5, Math.sin((i / n) * 2 * Math.PI) * 5] as [number, number]);
    const lines = labelLines(t, labelsFor(createWallIndex({ floorPolygon: poly, openings: [op('w', 0, 'WINDOW')] }), [0, 0]));
    expect(lines.join(' ')).toMatch(/\. duvardan/);
    expect(lines.join(' ')).not.toMatch(/Pencere/);
  });
});

describe('i18n: every new string and every engine code, both locales', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const locales = { tr: JSON.parse(read('../../i18n/locales/tr.json')), en: JSON.parse(read('../../i18n/locales/en.json')) } as { tr: Json; en: Json };
  const get = (obj: Json, path: string): Json | undefined => path.split('.').reduce<Json | undefined>((o, k) => (o && typeof o === 'object' ? (o as { [k: string]: Json })[k] : undefined), obj);

  it('every code areaEdit.ts can emit has a text under areaEdit.errors or the raised / ceiling errors', () => {
    const src = read('../../../../../packages/scene-engine/src/areaEdit.ts');
    const suffixes = [...src.matchAll(/code\(kind, '([A-Z_]+)'\)/g)].map((m) => m[1]!);
    const plain = [...src.matchAll(/'((?:[A-Z]+_)+[A-Z]+)'/g)].map((m) => m[1]!).filter((c) => !suffixes.includes(c));
    const viaKind = suffixes.flatMap((x) => [`RAISED_${x}`, `CEILING_${x}`]);
    const codes = [...new Set([...plain, ...viaKind])];
    expect(codes).toEqual(expect.arrayContaining(['AREA_TOO_SMALL', 'NOT_DRAGGABLE', 'VERTEX_MIN', 'VERTEX_MAX', 'HANDLE_INVALID', 'AREA_NOT_FOUND', 'CONVERT_NOT_POSSIBLE', 'CONVERT_AMBIGUOUS', 'RAISED_SPLIT_INVALID', 'CEILING_SPLIT_INVALID', 'CEILING_SHAPE_CONFLICT']));
    for (const [lng, json] of Object.entries(locales)) {
      for (const code of codes) {
        const found = [`editor.areaEdit.errors.${code}`, `editor.raisedArea.errors.${code}`, `editor.ceilingArea.errors.${code}`].some((p) => typeof get(json, p) === 'string');
        expect(found, `${lng}: ${code}`).toBe(true);
      }
    }
  });

  it('areaEdit and wallName have identical key sets in tr and en, and every key the code uses exists', () => {
    const keys = (o: Json | undefined, p = ''): string[] => Object.entries((o ?? {}) as { [k: string]: Json }).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
    for (const root of ['editor.areaEdit', 'editor.wallName']) {
      expect(keys(get(locales.tr, root)).sort()).toEqual(keys(get(locales.en, root)).sort());
    }
    const files = ['AreaEditLayer.tsx', 'AreaEditToolbar.tsx', 'AreaDragPreview.tsx', 'useAreaEditPerf.tsx', 'wallLabelText.ts', 'areaEditErrors.ts'].map((f) => read(`./${f}`)).join('\n');
    const literal = [...files.matchAll(/'(editor\.(?:areaEdit|wallName)\.[A-Za-z.]+)'/g)].map((m) => m[1]!);
    const templ = [...read('./AreaEditToolbar.tsx').matchAll(/`\$\{P\}\.([A-Za-z.]+)`/g)].map((m) => `editor.areaEdit.${m[1]}`);
    for (const key of [...literal, ...templ].filter((k) => !k.endsWith('.'))) {
      expect(typeof get(locales.tr, key), `tr ${key}`).toBe('string');
      expect(typeof get(locales.en, key), `en ${key}`).toBe('string');
    }
    // the dynamic families
    for (const op of ['toFree', 'toSplit', 'toSplitEdge', 'splitToRect', 'freeToRect']) expect(typeof get(locales.tr, `editor.areaEdit.convert.${op}`)).toBe('string');
    for (const k of ['Door', 'Window', 'Passage']) for (const pre of ['from', 'on', 'name']) for (const n of ['', 'N']) expect(typeof get(locales.tr, `editor.wallName.${pre}${k}${n}`), `${pre}${k}${n}`).toBe('string');
  });
});
