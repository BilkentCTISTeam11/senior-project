import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DRAPE_FAIL_CLOSED_LEAVES,
  DRAPE_RULE_LEAVES,
  DRAPE_RULES_BY_VERSION,
  drapeRuleViolations,
  type DrapeRuleInput,
} from './drape-rules';
import {
  ObjectDrapeSchema,
  OBJECT_DRAPE_RULES,
  objectDrapeViolations,
  type ObjectMeasured,
} from './object-import';

const blender = (name: string) =>
  readFileSync(new URL(`../../../tools/catalog-cv216/blender/${name}`, import.meta.url), 'utf8');
interface DrapeFile {
  version: number;
  rules: unknown;
  assets: Record<
    string,
    {
      leaf: string;
      ref: { w: number; l: number };
      outer: { w: number; l: number; h: number };
      drape: { side: number; foot: number; down: number };
    }
  >;
}
interface GuardRow {
  name: string;
  leaf: string;
  bounds: { width: number; depth: number; height: number };
  drape: DrapeRuleInput;
  expect: string[];
}
const file = JSON.parse(blender('drape-v1.json')) as DrapeFile;
const guard = JSON.parse(blender('drape-guard-matrix-24b2.json')) as GuardRow[];

describe('CV2-24 4j drape rules (mirror of drape-v1.json rules)', () => {
  it('is exactly the rules table of the generated drape-v1.json (version 4)', () => {
    expect(file.version).toBe(4);
    expect(JSON.parse(JSON.stringify(DRAPE_RULES_BY_VERSION))).toEqual(file.rules);
    expect([...DRAPE_RULE_LEAVES].sort()).toEqual(['carsaf', 'yatak-ortusu', 'yorgan-nevresim']);
    expect([...DRAPE_FAIL_CLOSED_LEAVES].sort()).toEqual([...DRAPE_RULE_LEAVES].sort());
    // F8: the head offset is a version-keyed constant per leaf, not a column
    expect(DRAPE_RULES_BY_VERSION['4']!.headOffsetM).toEqual({
      carsaf: 0,
      'yatak-ortusu': 0.55,
      'yorgan-nevresim': 0.55,
    });
  });

  it('judges every row of the guard fixture exactly as the Python reference does', () => {
    expect(guard.length).toBeGreaterThan(30);
    for (const row of guard)
      expect(drapeRuleViolations(row.leaf, row.drape, row.bounds), row.name).toEqual(row.expect);
    const names = guard.map((r) => r.name);
    expect(names).toContain('reject-yorgan-nevresim-version-3');
    expect(names).toContain('reject-yorgan-nevresim-version-unknown');
    expect(names).not.toContain('reject-yatak-ortusu-no-rule-until-4m');
    expect(names).toContain('accept-yatak-ortusu-160-v4');
    expect(names).toContain('reject-yatak-ortusu-duvet-shaped');
    expect(names).toContain('reject-yorgan-nevresim-bedspread-shaped');
    expect(new Set(guard.flatMap((r) => r.expect))).toEqual(
      new Set([
        'unknown_version',
        'no_leaf_rule',
        'width',
        'depth',
        'side',
        'foot',
        'down',
        'height_above_rest',
      ]),
    );
  });

  it('accepts all 120 measured entries and they satisfy the 4c ranges (side / foot <= 0.35, 0 < down < height, ref 0.5-2.5)', () => {
    const ids = Object.keys(file.assets);
    expect(ids).toHaveLength(120);
    let maxSideFoot = 0;
    for (const id of ids) {
      const e = file.assets[id]!;
      const drape = { version: 4, ...e.drape, refW: e.ref.w, refL: e.ref.l };
      expect(
        drapeRuleViolations(e.leaf, drape, {
          width: e.outer.w,
          depth: e.outer.l,
          height: e.outer.h,
        }),
        id,
      ).toEqual([]);
      expect(() => ObjectDrapeSchema.parse(drape), id).not.toThrow();
      expect(e.drape.down).toBeLessThan(e.outer.h);
      maxSideFoot = Math.max(maxSideFoot, e.drape.side, e.drape.foot);
    }
    expect(maxSideFoot).toBeLessThanOrEqual(OBJECT_DRAPE_RULES.sideFootMaxM);
    expect(maxSideFoot).toBeGreaterThan(0.2); // measured 0.155-0.203 (bedspread 0.17-0.20): the 0.35 CHECK of #146 holds with margin
  });

  it('fails closed on an unknown version, a retired version 3, a leaf without a row and a prototype-key version', () => {
    const e = file.assets['yorgan-nevresim-ranforce-gri-160']!;
    const bounds = { width: e.outer.w, depth: e.outer.l, height: e.outer.h };
    const drape = { version: 4, ...e.drape, refW: e.ref.w, refL: e.ref.l };
    for (const version of [3, 5, 0, -1, 4.5, Number.NaN])
      expect(
        drapeRuleViolations('yorgan-nevresim', { ...drape, version }, bounds),
        String(version),
      ).toEqual(['unknown_version']);
    expect(drapeRuleViolations('kanepe', drape, bounds)).toEqual(['no_leaf_rule']);
    expect(drapeRuleViolations('yatak-ortusu', { ...drape, version: 3 }, bounds)).toEqual([
      'unknown_version',
    ]);
    expect(drapeRuleViolations('constructor', drape, bounds)).toEqual(['no_leaf_rule']);
    expect(drapeRuleViolations('yorgan-nevresim', { ...drape, version: 4 }, bounds, {})).toEqual([
      'unknown_version',
    ]);
  });
});

describe('CV2-24 4j the importer verify rules for a record of a drape leaf', () => {
  const measuredOf = (w: number, h: number, d: number) =>
    ({
      primary: { bounds: { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] } },
    }) as unknown as Pick<ObjectMeasured, 'primary' | 'fold'>;
  const codes = (categorySlug: string, drape: DrapeRuleInput, w: number, h: number, d: number) =>
    objectDrapeViolations({ categorySlug, drape } as never, measuredOf(w, h, d), null);
  const duvet = file.assets['yorgan-nevresim-ranforce-gri-160']!;
  const spread = file.assets['yatak-ortusu-pike-beyaz-160']!;
  const sheet = file.assets['carsaf-ranforce-beyaz-160']!;
  const asDrape = (e: DrapeFile['assets'][string], version = 4): DrapeRuleInput => ({
    version,
    ...e.drape,
    refW: e.ref.w,
    refL: e.ref.l,
  });

  it('passes a measured version-4 duvet, bedspread and sheet (side = foot = 0 and the 7 mm skin are inside the 4c checks)', () => {
    expect(
      codes('yorgan-nevresim', asDrape(duvet), duvet.outer.w, duvet.outer.h, duvet.outer.l),
    ).toEqual([]);
    expect(
      codes('yatak-ortusu', asDrape(spread), spread.outer.w, spread.outer.h, spread.outer.l),
    ).toEqual([]);
    expect(codes('carsaf', asDrape(sheet), sheet.outer.w, sheet.outer.h, sheet.outer.l)).toEqual(
      [],
    );
  });
  it('refuses version 3 and unknown versions for every drape leaf, the bedspread included, and a duvet-shaped bedspread', () => {
    expect(
      codes('yorgan-nevresim', asDrape(duvet, 3), duvet.outer.w, duvet.outer.h, duvet.outer.l),
    ).toEqual(['drape_unknown_version']);
    expect(codes('carsaf', asDrape(sheet, 9), sheet.outer.w, sheet.outer.h, sheet.outer.l)).toEqual(
      ['drape_unknown_version'],
    );
    expect(
      codes('yatak-ortusu', asDrape(spread, 3), spread.outer.w, spread.outer.h, spread.outer.l),
    ).toEqual(['drape_unknown_version']);
    expect(
      codes('yatak-ortusu', asDrape(spread, 9), spread.outer.w, spread.outer.h, spread.outer.l),
    ).toEqual(['drape_unknown_version']);
    // the rows are not conflated: the duvet's thick slab is not a bedspread (0.02-0.06), and the other way round
    expect(
      codes('yatak-ortusu', asDrape(duvet), duvet.outer.w, duvet.outer.h, duvet.outer.l),
    ).toEqual(['drape_rule_height_above_rest']);
    expect(
      codes('yorgan-nevresim', asDrape(spread), spread.outer.w, spread.outer.h, spread.outer.l),
    ).toEqual(['drape_rule_height_above_rest']);
  });
  it('refuses a drape that does not describe the measured bounds (the pre-rev-15 depth without the head offset, a thick sheet skin)', () => {
    expect(
      codes('yorgan-nevresim', asDrape(duvet), duvet.outer.w, duvet.outer.h, duvet.outer.l + 0.55),
    ).toEqual(['drape_rule_depth']);
    expect(
      codes('yatak-ortusu', asDrape(spread), spread.outer.w, spread.outer.h, spread.outer.l + 0.55),
    ).toEqual(['drape_rule_depth']);
    expect(
      codes('carsaf', asDrape(sheet), sheet.outer.w, sheet.outer.h + 0.004, sheet.outer.l),
    ).toEqual(['drape_rule_height_above_rest']);
  });
  it('leaves a drape record of any other category (and every 4c record) as before', () => {
    expect(
      codes(
        'spot',
        { version: 1, side: 0.02, foot: 0.02, down: 0.02, refW: 1, refL: 2 },
        0.1,
        0.035,
        0.1,
      ),
    ).toEqual([]);
    expect(
      objectDrapeViolations(
        { drape: { version: 1, side: 0.02, foot: 0.02, down: 0.02, refW: 1, refL: 2 } } as never,
        measuredOf(0.1, 0.035, 0.1),
        null,
      ),
    ).toEqual([]);
  });
});
