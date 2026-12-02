/**
 * AI-33 Phase 2 B1 / Phase 3 B2 (design 1.5, risk 2): population parity between the role registry and the LEGACY slug tables.
 *
 * B2 re-pointed the legacy tables to `POPULATIONS` / `POPULATION_SETS`. Parity stays meaningful (never tautological): every former legacy
 * declaration is kept here LITERALLY (`legacy`, its text as of 2026-12-01) and three checks run per table:
 *   1. the module now declares exactly the re-pointed line (`decl`, naming the population) and no longer the legacy literal;
 *   2. the population equals the slugs of the legacy literal, ORDER INCLUDED (legacy `.find` / `.filter` order and Set iteration order);
 *   3. the Set view (`POPULATION_SETS`) iterates in the same order.
 * The legacy modules are NOT imported (that would only compare the registry with itself); only kinds.ts is imported, because it is the
 * registry's INPUT, not a population it replaces. Tables that STAY (single slugs with different semantics, mixed lists) keep their
 * literal-and-facts checks below.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BAR_STOOLS, CLASSIFIED_LAYOUT_SLUGS, GROUP_PARTNER_RULES, LAYOUT_KIND_SLUGS, USE_ZONE_SLUGS } from '../kinds';
import { POPULATIONS, POPULATION_SETS, ROLE_REGISTRY, isSeatEntry, populationOf, type PopulationName } from './roles';
import type { Role } from './types';

const REPO = join(__dirname, '../../../../..');
const SE = 'packages/scene-engine/src';
const API = 'apps/api/src/ai/propose';

interface Legacy { file: string; line: number; decl: string }
/** The quoted slugs of a literal declaration, in source order. */
const slugsOf = (decl: string): string[] => [...decl.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
const sourceCache = new Map<string, string>();
const source = (file: string) => sourceCache.get(file) ?? (sourceCache.set(file, readFileSync(join(REPO, file), 'utf8')), sourceCache.get(file)!);

/**
 * Tables B2 re-pointed: `legacy` = the former declaration (literal expected slugs, in source order), `decl` = the current declaration.
 * `line` is the legacy line as of 2026-12-01 (informational only).
 */
interface Repointed {
  file: string; line: number; legacy: string; decl: string; population: PopulationName;
  /** The literal slugs when the legacy line also quotes non-slugs or names a constant (else: the quoted strings of `legacy`). */
  expected?: readonly string[];
}
const REPOINTED: readonly Repointed[] = [
  { file: `${SE}/layout/groups.ts`, line: 32, legacy: "const SOFAS = new Set(['kanepe', 'moduler-kanepe']);", decl: 'const SOFAS = POPULATION_SETS.sofa;', population: 'sofa' },
  { file: `${SE}/layout/groups.ts`, line: 33, legacy: "const ARMCHAIRS = new Set(['koltuk', 'berjer']);", decl: 'const ARMCHAIRS = POPULATION_SETS.armchair;', population: 'armchair' },
  { file: `${SE}/layout/groups.ts`, line: 34, legacy: "const SEATING_MEMBERS = new Set(['koltuk', 'berjer', 'puf', 'armut-koltuk']);", decl: 'const SEATING_MEMBERS = POPULATION_SETS.seatingMember;', population: 'seatingMember' },
  { file: `${SE}/layout/groups.ts`, line: 35, legacy: "const DINING_TABLES = new Set(['yemek-masasi', 'toplanti-masasi']);", decl: 'const DINING_TABLES = POPULATION_SETS.diningTable;', population: 'diningTable' },
  { file: `${SE}/layout/groups.ts`, line: 36, legacy: "const DESKS = new Set(['calisma-masasi']);", decl: 'const DESKS = POPULATION_SETS.desk;', population: 'desk' },
  { file: `${SE}/layout/groups.ts`, line: 37, legacy: "const PENDANTS = new Set(['avize-sarkit']);", decl: 'const PENDANTS = POPULATION_SETS.pendant;', population: 'pendant' },
  { file: `${SE}/layout/effective.ts`, line: 172, legacy: "const ARMCHAIRS = new Set(['koltuk', 'berjer', 'puf', 'armut-koltuk']);", decl: 'const ARMCHAIRS = POPULATION_SETS.seatingMember;', population: 'seatingMember' },
  { file: `${SE}/layout/effective.ts`, line: 174, legacy: "const SOFA_SLUGS = new Set(['kanepe', 'moduler-kanepe']);", decl: 'const SOFA_SLUGS = POPULATION_SETS.sofa;', population: 'sofa' },
  { file: `${SE}/layout/effective.ts`, line: 175, legacy: "const COFFEE_TABLES = new Set(['sehpa']);", decl: 'const COFFEE_TABLES = POPULATION_SETS.coffee;', population: 'coffee' },
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 178, legacy: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", decl: 'const SEAT_SLUGS = POPULATIONS.seatingAll;', population: 'seatingAll' },
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 179, legacy: "const SOFA_SLUGS = ['kanepe', 'moduler-kanepe'];", decl: 'const SOFA_SLUGS = POPULATIONS.sofa;', population: 'sofa' },
  { file: `${SE}/layout/rules/tv.ts`, line: 90, legacy: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", decl: 'const SEAT_SLUGS = POPULATIONS.seatingAll;', population: 'seatingAll' },
  { file: `${SE}/layout/rules/tv.ts`, line: 91, legacy: "const SOFA_SLUGS = ['kanepe', 'moduler-kanepe'];", decl: 'const SOFA_SLUGS = POPULATIONS.sofa;', population: 'sofa' },
  { file: `${SE}/layout/rules/rugCoversSeats.ts`, line: 16, legacy: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", decl: 'const SEAT_SLUGS = POPULATIONS.seatingAll;', population: 'seatingAll' },
  { file: `${SE}/layout/rules/rugCoversSeats.ts`, line: 18, legacy: "const COFFEE_SLUG = 'sehpa';", decl: 'const COFFEE_TABLES = POPULATION_SETS.coffee;', population: 'coffee' },
  { file: `${SE}/layout/rules/allSeatsView.ts`, line: 17, legacy: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'];", decl: 'const SEAT_SLUGS = POPULATIONS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)', population: 'livingSeat4' },
  { file: `${SE}/layout/rules/zones.ts`, line: 16, legacy: "const SOFA_SLUGS = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']);", decl: 'const SOFA_SLUGS = POPULATION_SETS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)', population: 'livingSeat4' },
  { file: `${SE}/layout/rules/zones.ts`, line: 45, legacy: "if (SOFA_SLUGS.has(slug)) seats.push({ id: item.id, fp, sofa: slug === 'kanepe' || slug === 'moduler-kanepe' });", decl: 'if (SOFA_SLUGS.has(slug)) seats.push({ id: item.id, fp, sofa: POPULATION_SETS.sofa.has(slug) });', population: 'sofa' },
  { file: `${SE}/layout/rules/evaluate.ts`, line: 5, legacy: "const TV_SLUGS = new Set(['tv-unitesi', 'televizyon']);", decl: 'const TV_SLUGS = POPULATION_SETS.tvAny; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)', population: 'tvAny' },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 22, legacy: "const SEAT_SLUGS: ReadonlySet<string> = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);", decl: 'const SEAT_SLUGS: ReadonlySet<string> = POPULATION_SETS.seatingAll; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)', population: 'seatingAll' },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 183, legacy: "return s.slug === COFFEE_SLUG && s.item.anchor === 'FLOOR'", decl: 'const COFFEE_TABLES = POPULATION_SETS.coffee;', population: 'coffee', expected: ['sehpa'] },
  { file: `${SE}/layout/accentPlacement.ts`, line: 40, legacy: "const SEAT_SLUGS: ReadonlySet<string> = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']);", decl: 'const SEAT_SLUGS: ReadonlySet<string> = POPULATION_SETS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)', population: 'livingSeat4' },
  { file: `${API}/living-guard.ts`, line: 18, legacy: "const SOFAS = ['kanepe', 'moduler-kanepe'];", decl: 'const SOFAS = POPULATIONS.sofa; // AI-33 B2: role registry population (parity in scene-engine graph/roles.parity.test.ts)', population: 'sofa' },
  { file: `${API}/seating-group.ts`, line: 406, legacy: "export const VIRTUAL_SEATS: ReadonlySet<string> = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);", decl: 'export const VIRTUAL_SEATS: ReadonlySet<string> = POPULATION_SETS.seatingAll;', population: 'seatingAll' },
  { file: `${API}/place-mixed-dining.ts`, line: 7, legacy: "export const isLivingSeat = (category: string) => ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'].includes(category);", decl: 'export const isLivingSeat = (category: string) => POPULATIONS.livingSeat4.includes(category);', population: 'livingSeat4' },
  { file: `${API}/proposal-trace.ts`, line: 80, legacy: "if (trim.fields.includes('facing') && rows.some(r => r.alias === trim.item && ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'].includes(r.category ?? ''))", decl: "if (trim.fields.includes('facing') && rows.some(r => r.alias === trim.item && POPULATIONS.livingSeat4.includes(r.category ?? ''))", population: 'livingSeat4', expected: ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'] },
  { file: `${API}/pipeline.ts`, line: 378, legacy: "const DINING_TABLE_CATEGORIES: ReadonlySet<string> = new Set(['yemek-masasi', 'toplanti-masasi']);", decl: 'const DINING_TABLE_CATEGORIES: ReadonlySet<string> = POPULATION_SETS.diningTable;', population: 'diningTable' },
  { file: `${API}/pipeline.ts`, line: 380, legacy: "const DINING_SEAT_CATEGORIES: ReadonlySet<string> = new Set(['sandalye', 'misafir-sandalyesi']);", decl: 'const DINING_SEAT_CATEGORIES: ReadonlySet<string> = POPULATION_SETS.diningSeatApi;', population: 'diningSeatApi' },
];

/**
 * Single-slug and mixed tables that STAY after B2 (different semantics from every population: a narrower single slug, two slugs read apart,
 * or a mixed list; each declaration carries a `B2 kept` comment). Each slug must have the registry facts named.
 */
type Fact = (slug: string) => boolean;
const entry = (slug: string) => ROLE_REGISTRY[slug];
const has = (role: Role): Fact => (s) => entry(s)?.roles.includes(role) ?? false;
const first = (role: Role): Fact => (s) => entry(s)?.roles[0] === role;
const STAYING: readonly (Legacy & { facts: Fact[] })[] = [
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 420, decl: "const DINING_SLUGS = ['yemek-masasi', 'sandalye'];", facts: [(s) => entry(s)?.anchorOf === 'dining', (s) => entry(s)?.seatClass === 'chair'] },
  { file: `${SE}/layout/diningArchetypes.ts`, line: 80, decl: "export const DINING_TABLE = 'yemek-masasi', DINING_CHAIR = 'sandalye', DINING_RUG = 'hali';", facts: [(s) => entry(s)?.anchorOf === 'dining', first('diningSeat'), has('floorCovering')] },
  { file: `${SE}/layout/bedroomScoring.ts`, line: 31, decl: "export const BEDROOM_BED = 'yatak', BEDROOM_NIGHTSTAND = 'komodin', BEDROOM_WARDROBE = 'gardirop';", facts: [(s) => entry(s)?.anchorOf === 'sleeping', (s) => entry(s)?.supportClass === 'bedside', first('storage')] },
  { file: `${SE}/layout/rules/rugCoversSeats.ts`, line: 17, decl: "const RUG_SLUG = 'hali';", facts: [has('floorCovering')] },
  { file: `${SE}/layout/rules/evaluate.ts`, line: 6, decl: "const DINING_TABLE_SLUG = 'yemek-masasi';", facts: [(s) => entry(s)?.anchorOf === 'dining'] },
  { file: `${SE}/layout/rules/tv.ts`, line: 88, decl: "const TV_SLUG = 'televizyon', UNIT_SLUG = 'tv-unitesi';", facts: [(s) => entry(s)?.focalKind === 'tv' && entry(s)?.supportClass === undefined, (s) => entry(s)?.focalKind === 'tv' && entry(s)?.supportClass === 'unit'] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 23, decl: "export const COFFEE_SLUG = 'sehpa';", facts: [(s) => entry(s)?.supportClass === 'coffee'] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 24, decl: "export const TV_SLUG = 'televizyon';", facts: [(s) => entry(s)?.focalKind === 'tv'] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 25, decl: "export const TV_UNIT_SLUG = 'tv-unitesi';", facts: [(s) => entry(s)?.supportClass === 'unit'] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 26, decl: "const CHAIR_SLUG = 'sandalye';", facts: [first('diningSeat')] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 27, decl: "const DINING_TABLE_SLUG = 'yemek-masasi';", facts: [(s) => entry(s)?.anchorOf === 'dining'] },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 30, decl: "const RUG_SLUG = 'hali';", facts: [has('floorCovering')] },
  { file: `${SE}/layout/accentPlacement.ts`, line: 41, decl: "export const FLOOR_LAMP_SLUG = 'lambader';", facts: [(s) => entry(s)?.lightingClass === 'floor'] },
  { file: `${SE}/layout/accentPlacement.ts`, line: 42, decl: "export const SPOT_SLUG = 'spot';", facts: [(s) => entry(s)?.lightingClass === 'spot'] },
  { file: `${SE}/layout/functionalQuality.ts`, line: 87, decl: "const TV_UNIT = 'tv-unitesi', TV = 'televizyon';", facts: [(s) => entry(s)?.supportClass === 'unit', (s) => entry(s)?.focalKind === 'tv'] },
  { file: `${API}/living-guard.ts`, line: 19, decl: "const DINING = ['yemek-masasi', 'sandalye'];", facts: [(s) => entry(s)?.anchorOf === 'dining', (s) => entry(s)?.seatClass === 'chair'] },
];

/** validation.ts:171-173 (lower layer: never imports layout; the registry agrees with it, not the other way round). */
const VALIDATION = {
  rug: { file: `${SE}/validation.ts`, line: 171, decl: "const RUG_CATEGORIES = new Set(['hali', 'kilim', 'paspas']);" },
  table: { file: `${SE}/validation.ts`, line: 172, decl: "const TABLE_CATEGORIES = new Set(['yemek-masasi', 'sehpa', 'masa', 'calisma-masasi', 'yan-sehpa']);" },
  chair: { file: `${SE}/validation.ts`, line: 173, decl: "const CHAIR_CATEGORIES = new Set(['sandalye', 'tabure', 'bar-taburesi']);" },
} as const;
/** living-guard.ts:123, a mixed living-floor list (seats, coffee, side, TV unit, rug). */
const LIVING_FLOOR: Legacy = {
  file: `${API}/living-guard.ts`, line: 123,
  decl: "const LIVING_FLOOR = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk', 'sehpa', 'yan-sehpa', 'tv-unitesi', 'hali'];",
};

const STAYING_LEGACY: readonly Legacy[] = [...STAYING, ...Object.values(VALIDATION), LIVING_FLOOR];

const lines = (file: string) => source(file).split('\n').map((x) => x.trim());

describe('staying literal copies are current (risk 2: the copy cannot go stale)', () => {
  it.each(STAYING_LEGACY.map((l) => [`${l.file}:${l.line}`, l] as const))('%s still declares the copied literal', (_where, l) => {
    expect(lines(l.file)).toContain(l.decl);
  });
});

describe('B2 re-pointed tables: the module reads the population, and the population equals the legacy literal (order included)', () => {
  it.each(REPOINTED.map((l) => [`${l.file.split('/').pop()}:${l.line} -> ${l.population}`, l] as const))('%s', (_where, l) => {
    expect(lines(l.file), 'module declares the re-pointed line').toContain(l.decl);
    expect(lines(l.file), 'legacy literal is gone').not.toContain(l.legacy);
    expect(l.decl).toMatch(new RegExp(`\\bPOPULATION(?:S|_SETS)\\.${l.population}\\b`));
    const expected = l.expected ?? slugsOf(l.legacy);
    expect([...POPULATIONS[l.population]]).toEqual(expected);
    expect([...POPULATION_SETS[l.population]]).toEqual(expected);
  });

  it('every population is read by at least one re-pointed table', () => {
    const used = new Set(REPOINTED.map((l) => l.population));
    expect(Object.keys(POPULATIONS).filter((p) => !used.has(p as PopulationName))).toEqual([]);
  });

  it('populations are frozen arrays and their Set views are Sets', () => {
    for (const name of Object.keys(POPULATIONS) as PopulationName[]) {
      expect(Object.isFrozen(POPULATIONS[name]), name).toBe(true);
      expect(POPULATION_SETS[name]).toBeInstanceOf(Set);
    }
  });
});

describe('staying single-slug and mixed tables agree with the registry', () => {
  it.each(STAYING.map((l) => [`${l.file.split('/').pop()}:${l.line}`, l] as const))('%s', (_where, l) => {
    const slugs = slugsOf(l.decl);
    expect(slugs.length).toBe(l.facts.length);
    slugs.forEach((slug, i) => expect(l.facts[i]!(slug), slug).toBe(true));
  });

  it('living-guard LIVING_FLOOR = living seats + coffee/side/unit support surfaces + rug', () => {
    for (const slug of slugsOf(LIVING_FLOOR.decl)) {
      const e = entry(slug)!;
      const ok = POPULATIONS.seatingAll.includes(slug) || ['coffee', 'side', 'unit'].includes(e.supportClass ?? '') || e.roles.includes('floorCovering');
      expect(ok, slug).toBe(true);
    }
  });
});

describe('validator productKind agreement (validation.ts:171-173)', () => {
  it('RUG_CATEGORIES = the floorCovering population', () => {
    expect(new Set(populationOf((e) => e.roles.includes('floorCovering')))).toEqual(new Set(slugsOf(VALIDATION.rug.decl)));
  });
  it('TABLE_CATEGORIES are dining / work / support surfaces', () => {
    const surfaces: Role[] = ['diningSurface', 'workSurface', 'supportSurface'];
    for (const slug of slugsOf(VALIDATION.table.decl)) expect(entry(slug)!.roles.some((r) => surfaces.includes(r)), slug).toBe(true);
  });
  it('CHAIR_CATEGORIES are dining seats', () => {
    for (const slug of slugsOf(VALIDATION.chair.decl)) expect(entry(slug)!.roles, slug).toContain('diningSeat');
  });
});

describe('kinds.ts facts agree with the registry (kinds is the registry input, not re-pointed)', () => {
  it('every classified layout slug has a registry row', () => {
    expect([...CLASSIFIED_LAYOUT_SLUGS].filter((s) => entry(s) === undefined)).toEqual([]);
  });
  it('seating kind = seatingAll; focal kind = tvAny; bed kind = sleeping anchors', () => {
    expect(new Set(LAYOUT_KIND_SLUGS.seating)).toEqual(new Set(POPULATIONS.seatingAll));
    expect([...LAYOUT_KIND_SLUGS.focal]).toEqual([...POPULATIONS.tvAny]);
    expect(new Set(LAYOUT_KIND_SLUGS.bed)).toEqual(new Set(populationOf((e) => e.anchorOf === 'sleeping')));
  });
  it('tuckingSeat / solidSeat slugs are seats; seats outside the living kinds are exactly those plus the validator-only bar stool', () => {
    for (const slug of [...LAYOUT_KIND_SLUGS.tuckingSeat, ...LAYOUT_KIND_SLUGS.solidSeat]) expect(isSeatEntry(entry(slug)!), slug).toBe(true);
    const tableSeats = populationOf((e) => isSeatEntry(e) && !['sofa', 'armchair', 'pouf'].includes(e.seatClass ?? ''));
    expect(new Set(tableSeats)).toEqual(new Set([...LAYOUT_KIND_SLUGS.tuckingSeat, ...LAYOUT_KIND_SLUGS.solidSeat, 'bar-taburesi']));
  });
  it('BAR_STOOLS = the barStool rows', () => {
    expect(new Set(populationOf((e) => e.barStool === true))).toEqual(new Set(BAR_STOOLS));
  });
  it('lamps are lighting, rugs are floor coverings, table kinds are surfaces', () => {
    for (const slug of LAYOUT_KIND_SLUGS.lamp) expect(entry(slug)!.roles, slug).toEqual(['lighting']);
    for (const slug of LAYOUT_KIND_SLUGS.rug) expect(entry(slug)!.roles, slug).toEqual(['floorCovering']);
    for (const slug of LAYOUT_KIND_SLUGS.table)
      expect(entry(slug)!.roles.some((r) => r === 'diningSurface' || r === 'workSurface' || r === 'supportSurface'), slug).toBe(true);
  });
  it('use-zone slugs are registered with a front-bearing role', () => {
    const front: Role[] = ['viewerSeat', 'conversationSeat', 'readingSeat', 'diningSeat', 'workSeat', 'focal', 'storage', 'workSurface', 'diningSurface'];
    for (const slug of Object.keys(USE_ZONE_SLUGS)) expect(entry(slug)!.roles.some((r) => front.includes(r)), slug).toBe(true);
  });
  it('GROUP_PARTNER_RULES slug sides agree: komodin bedside, sehpa/yan-sehpa/bar-arabasi support, coffee partners = seatingMember', () => {
    const [, bedside, support, coffee] = GROUP_PARTNER_RULES;
    expect(bedside![0].slugs!.map((s) => entry(s)!.supportClass)).toEqual(['bedside']);
    for (const slug of support![0].slugs!) expect(entry(slug)!.roles[0], slug).toBe('supportSurface');
    expect(new Set(coffee![0].slugs)).toEqual(new Set(POPULATIONS.seatingMember));
    expect(coffee![1].slugs).toEqual([...POPULATIONS.coffee]);
  });
});
