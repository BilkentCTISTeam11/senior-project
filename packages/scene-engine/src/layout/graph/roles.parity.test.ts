/**
 * AI-33 Phase 2 B1 (design 1.5, risk 2): population parity between the role registry and the LEGACY slug tables.
 *
 * Every legacy table is copied here LITERALLY (its declaration text, with file:line as of 2026-12-01). Two checks per table:
 *   1. the declaration still appears verbatim in its source file (so this copy cannot silently go stale), and
 *   2. the slugs in that literal equal the registry population that will replace it (order kept for arrays).
 * The legacy modules are NOT imported and never read the registry (that would make parity tautological); only kinds.ts is imported,
 * because it is the registry's INPUT, not a population it replaces. Re-pointing (B2) is a separate commit after this is green.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BAR_STOOLS, CLASSIFIED_LAYOUT_SLUGS, GROUP_PARTNER_RULES, LAYOUT_KIND_SLUGS, USE_ZONE_SLUGS } from '../kinds';
import { POPULATIONS, ROLE_REGISTRY, isSeatEntry, populationOf, type PopulationName } from './roles';
import type { Role } from './types';

const REPO = join(__dirname, '../../../../..');
const SE = 'packages/scene-engine/src';
const API = 'apps/api/src/ai/propose';

interface Legacy { file: string; line: number; decl: string }
/** The quoted slugs of a literal declaration, in source order. */
const slugsOf = (decl: string): string[] => [...decl.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
const sourceCache = new Map<string, string>();
const source = (file: string) => sourceCache.get(file) ?? (sourceCache.set(file, readFileSync(join(REPO, file), 'utf8')), sourceCache.get(file)!);

/** Legacy tables a population replaces in B2. `ordered` = the legacy is an array (order kept), else a Set (compared as a set). */
const REPOINTABLE: readonly (Legacy & { population: PopulationName; ordered: boolean })[] = [
  { file: `${SE}/layout/groups.ts`, line: 32, decl: "const SOFAS = new Set(['kanepe', 'moduler-kanepe']);", population: 'sofa', ordered: false },
  { file: `${SE}/layout/groups.ts`, line: 33, decl: "const ARMCHAIRS = new Set(['koltuk', 'berjer']);", population: 'armchair', ordered: false },
  { file: `${SE}/layout/groups.ts`, line: 34, decl: "const SEATING_MEMBERS = new Set(['koltuk', 'berjer', 'puf', 'armut-koltuk']);", population: 'seatingMember', ordered: false },
  { file: `${SE}/layout/groups.ts`, line: 35, decl: "const DINING_TABLES = new Set(['yemek-masasi', 'toplanti-masasi']);", population: 'diningTable', ordered: false },
  { file: `${SE}/layout/groups.ts`, line: 36, decl: "const DESKS = new Set(['calisma-masasi']);", population: 'desk', ordered: false },
  { file: `${SE}/layout/groups.ts`, line: 37, decl: "const PENDANTS = new Set(['avize-sarkit']);", population: 'pendant', ordered: false },
  { file: `${SE}/layout/effective.ts`, line: 172, decl: "const ARMCHAIRS = new Set(['koltuk', 'berjer', 'puf', 'armut-koltuk']);", population: 'seatingMember', ordered: false },
  { file: `${SE}/layout/effective.ts`, line: 174, decl: "const SOFA_SLUGS = new Set(['kanepe', 'moduler-kanepe']);", population: 'sofa', ordered: false },
  { file: `${SE}/layout/effective.ts`, line: 175, decl: "const COFFEE_TABLES = new Set(['sehpa']);", population: 'coffee', ordered: false },
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 178, decl: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", population: 'seatingAll', ordered: true },
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 179, decl: "const SOFA_SLUGS = ['kanepe', 'moduler-kanepe'];", population: 'sofa', ordered: true },
  { file: `${SE}/layout/rules/tv.ts`, line: 90, decl: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", population: 'seatingAll', ordered: true },
  { file: `${SE}/layout/rules/tv.ts`, line: 91, decl: "const SOFA_SLUGS = ['kanepe', 'moduler-kanepe'];", population: 'sofa', ordered: true },
  { file: `${SE}/layout/rules/rugCoversSeats.ts`, line: 16, decl: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'];", population: 'seatingAll', ordered: true },
  { file: `${SE}/layout/rules/allSeatsView.ts`, line: 17, decl: "const SEAT_SLUGS = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'];", population: 'livingSeat4', ordered: true },
  { file: `${SE}/layout/rules/zones.ts`, line: 16, decl: "const SOFA_SLUGS = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']);", population: 'livingSeat4', ordered: false },
  { file: `${SE}/layout/rules/evaluate.ts`, line: 5, decl: "const TV_SLUGS = new Set(['tv-unitesi', 'televizyon']);", population: 'tvAny', ordered: false },
  { file: `${SE}/layout/orphanCoffee.ts`, line: 22, decl: "const SEAT_SLUGS: ReadonlySet<string> = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);", population: 'seatingAll', ordered: false },
  { file: `${SE}/layout/accentPlacement.ts`, line: 40, decl: "const SEAT_SLUGS: ReadonlySet<string> = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']);", population: 'livingSeat4', ordered: false },
  { file: `${API}/living-guard.ts`, line: 18, decl: "const SOFAS = ['kanepe', 'moduler-kanepe'];", population: 'sofa', ordered: true },
];

/** Single-slug and mixed tables that STAY (exported constants, oracles, mixed populations): each slug must have the registry facts named. */
type Fact = (slug: string) => boolean;
const entry = (slug: string) => ROLE_REGISTRY[slug];
const has = (role: Role): Fact => (s) => entry(s)?.roles.includes(role) ?? false;
const first = (role: Role): Fact => (s) => entry(s)?.roles[0] === role;
const STAYING: readonly (Legacy & { facts: Fact[] })[] = [
  { file: `${SE}/layout/seatingArchetypes.ts`, line: 420, decl: "const DINING_SLUGS = ['yemek-masasi', 'sandalye'];", facts: [(s) => entry(s)?.anchorOf === 'dining', (s) => entry(s)?.seatClass === 'chair'] },
  { file: `${SE}/layout/diningArchetypes.ts`, line: 80, decl: "export const DINING_TABLE = 'yemek-masasi', DINING_CHAIR = 'sandalye', DINING_RUG = 'hali';", facts: [(s) => entry(s)?.anchorOf === 'dining', first('diningSeat'), has('floorCovering')] },
  { file: `${SE}/layout/bedroomScoring.ts`, line: 31, decl: "export const BEDROOM_BED = 'yatak', BEDROOM_NIGHTSTAND = 'komodin', BEDROOM_WARDROBE = 'gardirop';", facts: [(s) => entry(s)?.anchorOf === 'sleeping', (s) => entry(s)?.supportClass === 'bedside', first('storage')] },
  { file: `${SE}/layout/rules/rugCoversSeats.ts`, line: 18, decl: "const COFFEE_SLUG = 'sehpa';", facts: [(s) => entry(s)?.supportClass === 'coffee'] },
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

const ALL_LEGACY: readonly Legacy[] = [...REPOINTABLE, ...STAYING, ...Object.values(VALIDATION), LIVING_FLOOR];

describe('legacy literal copies are current (risk 2: the copy cannot go stale)', () => {
  it.each(ALL_LEGACY.map((l) => [`${l.file}:${l.line}`, l] as const))('%s still declares the copied literal', (_where, l) => {
    expect(source(l.file).split('\n').map((x) => x.trim())).toContain(l.decl);
  });
});

describe('re-pointable tables equal their registry population (design 1.5)', () => {
  it.each(REPOINTABLE.map((l) => [`${l.file.split('/').pop()}:${l.line} -> ${l.population}`, l] as const))('%s', (_where, l) => {
    const legacy = slugsOf(l.decl);
    const population = [...POPULATIONS[l.population]];
    if (l.ordered) expect(population).toEqual(legacy);
    else expect(new Set(population)).toEqual(new Set(legacy));
    expect(population.length).toBe(legacy.length);
  });

  it('every population is used by at least one legacy table or the API dining pair', () => {
    const used = new Set(REPOINTABLE.map((l) => l.population));
    expect(Object.keys(POPULATIONS).filter((p) => !used.has(p as PopulationName))).toEqual(['diningSeatApi']);
    expect([...POPULATIONS.diningSeatApi]).toEqual(['sandalye', 'misafir-sandalyesi']);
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
