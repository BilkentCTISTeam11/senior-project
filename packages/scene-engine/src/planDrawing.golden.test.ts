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
 * level and for all levels in one frame, with and without furniture and an outer wall thickness, at both annotation scales:
 *
 * - `dxf`: the DXF of the drawing;
 * - `sheet`: the A3 `PlanSheet` of the drawing built for a sheet, as JSON with its numbers rounded to 1e-6 mm; `svg`: its SVG.
 *
 * A failure means that an existing plan changed. Only for an intended change, write the file again and say so in the PR:
 * `PLAN_GOLDEN_WRITE=1 pnpm --filter @keyif/scene-engine exec vitest run src/planDrawing.golden.test.ts`
 */
interface Hashes { dxf: string; sheet: string; svg: string }

const FILE = fileURLToPath(new URL('./__fixtures__/planDrawing.golden.json', import.meta.url));
const WRITE = process.env.PLAN_GOLDEN_WRITE === '1';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const round = (_: string, v: unknown): unknown => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 + 0 : v);

const CORPUS = ['a-evim', 'd-open-plan-l', 'e-duplex', 'f-villa', 'g-unplaced-invalid'];
const corpus = corpusHomes();
const homes: [string, DollhouseInput][] = [
  ['plan-test', planTestHome()],
  ['plan-features', planFeatureHome()],
  ...CORPUS.map((id): [string, DollhouseInput] => [id, corpus.find((h) => h.id === id)!.input]),
];

/** Two products in every room (one above the cut, one with a variant), one in no room, and one that left the catalogue. */
function furnitureOf(input: DollhouseInput): PlanFurnitureInput {
  const item = (o: Pick<PlanFurnitureItem, 'spaceId' | 'itemId' | 'productId' | 'name' | 'x' | 'z'> & Partial<PlanFurnitureItem>): PlanFurnitureItem =>
    ({ variantId: null, variantName: null, vendorName: 'Ahşap Atölye', y: 0, w: 1.2, d: 0.6, h: 0.75, r: 0, ...o });
  const items = input.spaces.flatMap((s, i) => {
    const ring = s.room.floorPolygon;
    const x = ring.reduce((sum, p) => sum + p[0], 0) / (ring.length || 1), z = ring.reduce((sum, p) => sum + p[1], 0) / (ring.length || 1);
    return [
      item({ spaceId: s.id, itemId: `t${i}`, productId: 'table', name: 'Çalışma masası', x, z, r: 0.4 * i }),
      item({ spaceId: s.id, itemId: `s${i}`, productId: `shelf-${i % 3}`, name: 'Duvar rafı', variantId: 'v', variantName: 'Ceviz', vendorName: null, x: x + 0.3, z: z - 0.4, y: 1.4, w: 0.8, d: 0.25 }),
    ];
  });
  return { items: [...items, item({ spaceId: 'nowhere', itemId: 'lost', productId: 'table', name: 'Çalışma masası', x: 0, z: 0 })], unknownProducts: 1 };
}

const seen: PlanDrawing[] = [];
function hashesOf(input: DollhouseInput, level: string | null, k: 1 | 2, options: PlanDrawingOptions): Hashes {
  const plain = homePlanDrawing(input, level, { ...options, annotationScale: k });
  const forSheet = homePlanDrawing(input, level, { ...options, annotationScale: k, sheet: true });
  seen.push(plain);
  const result = planSheet(forSheet, {
    paper: 'A3', scale: k === 2 ? 100 : 50,
    fields: { project: 'Moda Dairesi', client: 'Ayşe Yılmaz', sheetName: 'Rölöve planı', date: '14.12.2026', drawnBy: 'Ofis', revision: '1', pageNo: 1, pageCount: 2 },
  });
  if (!result.ok) throw new Error(`does not fit A3: ${JSON.stringify(result)}`);
  return { dxf: sha(planDrawingToDxf(plain)), sheet: sha(JSON.stringify(result.sheet, round)), svg: sha(planSheetToSvg(result.sheet)) };
}

const stored = (WRITE ? {} : JSON.parse(readFileSync(FILE, 'utf8'))) as Record<string, Hashes>;
const written: Record<string, Hashes> = {};

describe('the plan export output is frozen', () => {
  for (const [id, input] of homes) {
    const levels = [...input.levels.map((l) => l.id), null];
    it.each(levels)(`${id}, level %s`, (level) => {
      const actual: Record<string, Hashes> = {};
      for (const k of [1, 2] as const)
        for (const furniture of [undefined, furnitureOf(input)])
          for (const outerWallThickness of [null, 0.25]) {
            const key = [id, level ?? 'all', `k${k}`, furniture ? 'furniture' : 'survey', outerWallThickness ? 'wall25' : 'nowall'].join(' ');
            actual[key] = hashesOf(input, level, k, { homeName: 'Örnek Ev', outerWallThickness, furniture });
          }
      Object.assign(written, actual);
      if (!WRITE) expect(actual).toEqual(Object.fromEntries(Object.keys(actual).map((key) => [key, stored[key]])));
    }, 60_000);
  }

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
