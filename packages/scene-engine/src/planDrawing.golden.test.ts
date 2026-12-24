import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { corpusHomes } from './__fixtures__/homeCorpus';
import { planFeatureHome, planTestHome } from './__fixtures__/planTestHomes';
import type { DollhouseInput } from './homeDollhouse';
import { homePlanDrawing, PLAN_LAYERS, type PlanDrawing, type PlanDrawingOptions } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import type { PlanFurnitureInput, PlanFurnitureItem } from './planFurniture';
import { planSheet } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';

/**
 * PRO-V2-11 PR 1: the output of the plan export, frozen before its code is shared with the ceiling plan. SHA-256 of every output, for each
 * level and for all levels in one frame, with and without furniture and an outer wall thickness, at both annotation scales, on A3; and one
 * case each with another ±0,00 level and on A4:
 *
 * - `dxf`: the DXF of the drawing;
 * - `sheet`: the `PlanSheet` of the drawing built for a sheet, as JSON with its numbers rounded to 1e-6 mm; `svg`: its SVG.
 *
 * Rotations of 0 and 360 degrees are left out before hashing. A text rotation is written only when it is not exactly 0, so the last bit of a
 * `Math.atan2` decides whether the field is there, and that bit may differ between CPUs and JavaScript engines.
 *
 * `f-villa` has coordinates at a threshold of the engine, where that last bit moves them by up to a millimetre. Its hashes are therefore
 * compared on Linux x64 only, where they were made. Everywhere, all its cases are compared without their numbers (`shape`), and the numbers of
 * its fullest case within a tolerance (`planDrawing.golden.villa.json`).
 *
 * A failure means that an existing plan changed. Only for an intended change, write the files again, on Linux x64, and say so in the PR:
 * `PLAN_GOLDEN_WRITE=1 pnpm --filter @keyif/scene-engine exec vitest run src/planDrawing.golden.test.ts`
 */
interface Hashes { dxf: string; sheet: string; svg: string; shape?: string }
interface Outputs { dxf: string; sheet: string; svg: string }

const FILE = fileURLToPath(new URL('./__fixtures__/planDrawing.golden.json', import.meta.url));
const VILLA_FILE = fileURLToPath(new URL('./__fixtures__/planDrawing.golden.villa.json', import.meta.url));
const WRITE = process.env.PLAN_GOLDEN_WRITE === '1';
const VILLA = 'f-villa', VILLA_FULLEST = 'f-villa all k1 furniture wall25';
const EXACT_VILLA = process.platform === 'linux' && process.arch === 'x64';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const isFullTurn = (deg: number): boolean => deg === 0 || Math.abs(deg) === 360;
/** DXF as [group code, value] pairs, without the rotations (group 50) of 0 and 360 degrees. */
function dxfPairs(dxf: string): [string, string][] {
  const lines = dxf.split(/\r?\n/);
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) if (!(lines[i] === '50' && isFullTurn(Number(lines[i + 1])))) pairs.push([lines[i]!, lines[i + 1]!]);
  return pairs;
}
const svgText = (svg: string): string => svg.replace(/ transform="rotate\((\S+) [^"]*\)"/g, (all, deg: string) => (isFullTurn(Number(deg)) ? '' : all));
const FULL_TURN = Math.round(2 * Math.PI * 1e6) / 1e6;
const jsonValue = (key: string, v: unknown): unknown => {
  if (typeof v !== 'number') return v;
  const r = Math.round(v * 1e6) / 1e6 + 0;
  return key === 'rotation' && (r === 0 || Math.abs(r) === FULL_TURN) ? undefined : r;
};

/** The coordinates, sizes and angles of a DXF (group codes 10 to 59) and of an SVG (numbers in attributes), and what is left without them. */
const isReal = (code: string): boolean => Number(code) >= 10 && Number(code) <= 59;
const ATTRIBUTE = /="[^"]*"/g, NUMBER = /-?\d+(?:\.\d+)?/g;
const numbersOf = (o: Outputs) => ({
  dxf: dxfPairs(o.dxf).filter(([code]) => isReal(code)).map(([, v]) => Number(v)),
  svg: (svgText(o.svg).match(ATTRIBUTE) ?? []).flatMap((a) => (a.match(NUMBER) ?? []).map(Number)),
});
const shapeOf = (o: Outputs): string =>
  sha(dxfPairs(o.dxf).map(([code, v]) => `${code} ${isReal(code) ? '#' : v}`).join('\n') + svgText(o.svg).replace(ATTRIBUTE, (a) => a.replace(NUMBER, '#')));

/** `a-evim` is `evimStairHome.json`. Of the corpus, only homes whose output the last bit of a sine cannot change (and `f-villa`, see above). */
const CORPUS = ['a-evim', 'd-open-plan-l', 'f-villa', 'g-unplaced-invalid', 'h-stress17'];
const corpus = corpusHomes();
const homes: [string, DollhouseInput][] = [
  ['plan-test', planTestHome()],
  ['plan-features', planFeatureHome()],
  ...CORPUS.map((id): [string, DollhouseInput] => [id, corpus.find((h) => h.id === id)!.input]),
];

/**
 * Two products in every room (one above the cut, one with a variant), one in no room, and one that left the catalogue. The 0.1 mm keeps their
 * corners off the middle between two hundredths of a millimetre on the sheet, where the last bit would decide the rounding.
 */
function furnitureOf(input: DollhouseInput): PlanFurnitureInput {
  const item = (o: Pick<PlanFurnitureItem, 'spaceId' | 'itemId' | 'productId' | 'name' | 'x' | 'z'> & Partial<PlanFurnitureItem>): PlanFurnitureItem =>
    ({ variantId: null, variantName: null, vendorName: 'Ahşap Atölye', y: 0, w: 1.2, d: 0.6, h: 0.75, r: 0, ...o });
  const items = input.spaces.flatMap((s, i) => {
    const ring = s.room.floorPolygon;
    const x = ring.reduce((sum, p) => sum + p[0], 0) / (ring.length || 1), z = ring.reduce((sum, p) => sum + p[1], 0) / (ring.length || 1);
    return [
      item({ spaceId: s.id, itemId: `t${i}`, productId: 'table', name: 'Çalışma masası', x: x + 1e-4, z: z + 1e-4, r: 0.4 * i }),
      item({ spaceId: s.id, itemId: `s${i}`, productId: `shelf-${i % 3}`, name: 'Duvar rafı', variantId: 'v', variantName: 'Ceviz', vendorName: null, x: x + 0.3001, z: z - 0.4001, y: 1.4, w: 0.8, d: 0.25 }),
    ];
  });
  return { items: [...items, item({ spaceId: 'nowhere', itemId: 'lost', productId: 'table', name: 'Çalışma masası', x: 0, z: 0 })], unknownProducts: 1 };
}

const seen: PlanDrawing[] = [];
function outputsOf(input: DollhouseInput, level: string | null, k: 1 | 2, options: PlanDrawingOptions, paper: 'A3' | 'A4' = 'A3'): Outputs {
  const plain = homePlanDrawing(input, level, { ...options, annotationScale: k });
  const forSheet = homePlanDrawing(input, level, { ...options, annotationScale: k, sheet: true });
  seen.push(plain);
  const result = planSheet(forSheet, {
    paper, scale: k === 2 ? 100 : 50,
    fields: { project: 'Moda Dairesi', client: 'Ayşe Yılmaz', sheetName: 'Rölöve planı', date: '14.12.2026', drawnBy: 'Ofis', revision: '1', pageNo: 1, pageCount: 2 },
  });
  if (!result.ok) throw new Error(`does not fit ${paper}: ${JSON.stringify(result)}`);
  return { dxf: planDrawingToDxf(plain), sheet: JSON.stringify(result.sheet, jsonValue), svg: planSheetToSvg(result.sheet) };
}
const hashesOf = (o: Outputs): Hashes => ({ dxf: sha(dxfPairs(o.dxf).join('\n')), sheet: sha(o.sheet), svg: sha(svgText(o.svg)) });

const stored = (WRITE ? {} : JSON.parse(readFileSync(FILE, 'utf8'))) as Record<string, Hashes>;
const written: Record<string, Hashes> = {};
/** Compares the cases with the stored ones, or keeps them for writing. */
function check(actual: Record<string, Hashes>, exact = true): void {
  Object.assign(written, actual);
  if (WRITE) return;
  const pick = (h: Hashes | undefined) => (exact || !h ? h : { shape: h.shape });
  const keys = Object.keys(actual);
  expect(Object.fromEntries(keys.map((key) => [key, pick(actual[key])]))).toEqual(Object.fromEntries(keys.map((key) => [key, pick(stored[key])])));
}

describe('the plan export output is frozen', () => {
  for (const [id, input] of homes) {
    const levels = [...input.levels.map((l) => l.id), null];
    it.each(levels)(`${id}, level %s`, (level) => {
      const actual: Record<string, Hashes> = {};
      for (const k of [1, 2] as const)
        for (const furniture of [undefined, furnitureOf(input)])
          for (const outerWallThickness of [null, 0.25]) {
            const key = [id, level ?? 'all', `k${k}`, furniture ? 'furniture' : 'survey', outerWallThickness ? 'wall25' : 'nowall'].join(' ');
            const outputs = outputsOf(input, level, k, { homeName: 'Örnek Ev', outerWallThickness, furniture });
            actual[key] = { ...hashesOf(outputs), ...(id === VILLA ? { shape: shapeOf(outputs) } : {}) };
          }
      check(actual, id !== VILLA || EXACT_VILLA);
    }, 60_000);
  }

  it('the upper level as ±0,00, and an A4 sheet', () => {
    const input = planTestHome();
    check({
      'plan-test all k1 zero-upper': hashesOf(outputsOf(input, null, 1, { homeName: 'Örnek Ev', zeroLevelId: input.levels[1]!.id })),
      'plan-test all k2 A4': hashesOf(outputsOf(input, null, 2, { homeName: 'Örnek Ev' }, 'A4')),
    });
  });

  it(`${VILLA_FULLEST}: the numbers, within 1 mm in the DXF and 0.05 mm on the sheet`, () => {
    const input = homes.find(([id]) => id === VILLA)![1];
    const actual = numbersOf(outputsOf(input, null, 1, { homeName: 'Örnek Ev', outerWallThickness: 0.25, furniture: furnitureOf(input) }));
    if (WRITE) writeFileSync(VILLA_FILE, `${JSON.stringify(actual)}\n`);
    const reference = JSON.parse(readFileSync(VILLA_FILE, 'utf8')) as typeof actual;
    for (const [part, tolerance] of [['dxf', 1], ['svg', 0.05]] as const) {
      expect(actual[part].length, part).toBe(reference[part].length);
      expect(actual[part].flatMap((v, i) => (Math.abs(v - reference[part][i]!) <= tolerance ? [] : [{ part, i, v, stored: reference[part][i] }]))).toEqual([]);
    }
  });

  it('holds exactly these cases, and they reach every layer, note and symbol of the drawing', () => {
    if (WRITE) writeFileSync(FILE, `{\n${Object.entries(written).map(([key, h]) => `  ${JSON.stringify(key)}: ${JSON.stringify(h)}`).join(',\n')}\n}\n`);
    else expect(Object.keys(stored)).toEqual(Object.keys(written));
    const used = new Set(seen.flatMap((d) => d.entities.map((e) => e.layer)));
    expect(PLAN_LAYERS.map((l) => l.name).filter((name) => !used.has(name))).toEqual([]);
    const inserted = new Set(seen.flatMap((d) => d.entities.flatMap((e) => (e.kind === 'insert' ? [e.block] : []))));
    expect(seen[0]!.blocks.map((b) => b.name).filter((name) => !inserted.has(name))).toEqual([]);
    for (const list of ['unplaced', 'overlapping', 'unknownSwings', 'unmatchedDoors'] as const) expect(seen.some((d) => d.report[list].length > 0), list).toBe(true);
    expect(seen.some((d) => d.entities.some((e) => e.kind === 'text' && e.text === 'BOŞLUK'))).toBe(true);
  });
});
