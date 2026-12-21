/**
 * AI-33 Phase 3 B2: the DATA half of the functional role registry (graph/roles.ts re-exports everything here; one registry, one source).
 *
 * Split out of roles.ts so the legacy layout modules can read `POPULATIONS` / `POPULATION_SETS` without an import cycle: roles.ts needs
 * `productKind` (validation.ts) and `itemDims` at runtime, and validation.ts -> layout/cohesion.ts -> effective.ts / groups.ts at runtime, so
 * groups.ts or effective.ts importing roles.ts would close a cycle (roles -> validation -> cohesion -> groups -> roles). This module is a leaf:
 * it imports TYPES only (./types), so any module may import it (pinned by roles.test.ts "registry.ts is a leaf").
 */
import type { Role, RoleEntry } from './types';

/**
 * Sub-class of a `lighting` row. Local to the registry (not part of the frozen graph contract): it only exists so the `pendant`
 * population (groups.ts `PENDANTS`) is a registry predicate instead of a re-typed slug.
 */
export type LightingClass = 'pendant' | 'ceiling' | 'spot' | 'panel' | 'wall' | 'strip' | 'floor' | 'table';

/** A registry row: the frozen `RoleEntry` plus the registry-local lighting sub-class. */
export interface RegistryEntry extends RoleEntry {
  lightingClass?: LightingClass;
}

const OUT_OF_SCOPE: RegistryEntry = { roles: ['unknown'], unknown: 'outOfScope' };
const STORAGE: RegistryEntry = { roles: ['storage'] };
const DECOR: RegistryEntry = { roles: ['decor'] };
const RUG: RegistryEntry = { roles: ['floorCovering'] };
const SLEEPING: RegistryEntry = { roles: ['sleepingSurface'], anchorOf: 'sleeping' };
const light = (lightingClass: LightingClass): RegistryEntry => ({ roles: ['lighting'], lightingClass });

/**
 * One row per CATEGORY_TREE leaf (apps/api/src/ai/propose/vocabulary.ts; roles-vocabulary.spec.ts pins that) plus the validator-only
 * slugs `kilim`, `paspas`, `bar-taburesi`, `masa` (validation.ts `productKind`). Row ORDER matters: populations are filtered in this order,
 * which is the order of the legacy literal arrays (sofas, then armchairs, then poufs).
 */
const ROWS: readonly (readonly [string, RegistryEntry])[] = [
  // Living seats.
  ['kanepe', { roles: ['viewerSeat', 'conversationSeat'], seatClass: 'sofa', anchorOf: 'seating' }],
  ['moduler-kanepe', { roles: ['viewerSeat', 'conversationSeat'], seatClass: 'sofa', anchorOf: 'seating' }],
  ['koltuk', { roles: ['viewerSeat', 'conversationSeat', 'readingSeat'], seatClass: 'armchair' }],
  ['berjer', { roles: ['viewerSeat', 'conversationSeat', 'readingSeat'], seatClass: 'armchair' }],
  ['puf', { roles: ['conversationSeat', 'viewerSeat'], seatClass: 'pouf' }],
  ['armut-koltuk', { roles: ['conversationSeat', 'viewerSeat'], seatClass: 'pouf' }],
  // Table and desk seats.
  ['sandalye', { roles: ['diningSeat'], seatClass: 'chair' }],
  ['misafir-sandalyesi', { roles: ['diningSeat', 'workSeat'], seatClass: 'chair' }],
  ['calisma-koltugu', { roles: ['workSeat', 'diningSeat'], seatClass: 'task' }],
  ['tabure', { roles: ['diningSeat'], seatClass: 'stool', barStool: true }],
  ['bar-taburesi', { roles: ['diningSeat'], seatClass: 'stool', barStool: true }],
  // Anchor surfaces.
  ['yemek-masasi', { roles: ['diningSurface'], anchorOf: 'dining' }],
  ['toplanti-masasi', { roles: ['diningSurface', 'workSurface'], anchorOf: 'dining' }],
  ['calisma-masasi', { roles: ['workSurface'], anchorOf: 'work' }],
  ['makyaj-masasi', { roles: ['workSurface', 'storage'] }],
  // Support surfaces and focals.
  ['sehpa', { roles: ['supportSurface'], supportClass: 'coffee' }],
  ['yan-sehpa', { roles: ['supportSurface'], supportClass: 'side' }],
  ['bar-arabasi', { roles: ['supportSurface'], supportClass: 'cart' }],
  ['masa', { roles: ['supportSurface'] }],
  ['tv-unitesi', { roles: ['focal', 'storage', 'supportSurface'], focalKind: 'tv', supportClass: 'unit' }],
  ['televizyon', { roles: ['focal'], focalKind: 'tv' }],
  // Sleeping.
  ['yatak', SLEEPING],
  ['ranza', SLEEPING],
  ['cocuk-karyolasi', SLEEPING],
  ['besik', SLEEPING],
  ['komodin', { roles: ['supportSurface', 'storage'], supportClass: 'bedside' }],
  // Storage.
  ['gardirop', STORAGE],
  ['dolap', STORAGE],
  ['kitaplik', STORAGE],
  ['vitrin', STORAGE],
  ['sifonyer', STORAGE],
  ['konsol-dresuar', STORAGE],
  ['ayakkabilik-portmanto', STORAGE],
  ['duvar-rafi', STORAGE],
  ['mutfak-dolabi', STORAGE],
  ['lavabo-dolabi', STORAGE],
  ['aynali-dolap', STORAGE],
  // Lighting.
  ['lambader', light('floor')],
  ['masa-lambasi', light('table')],
  ['avize-sarkit', light('pendant')],
  ['plafonyer', light('ceiling')],
  ['spot', light('spot')],
  ['ray-spot', light('spot')],
  ['panel-armatur', light('panel')],
  ['duvar-aplik', light('wall')],
  ['led-serit', light('strip')],
  // Floor coverings.
  ['hali', RUG],
  ['kilim', RUG],
  ['paspas', RUG],
  // Decor.
  ['tablo', DECOR],
  ['ayna', DECOR],
  ['vazo-obje', DECOR],
  ['bitki', DECOR],
  ['duvar-saati', DECOR],
  ['kutu-sepet', DECOR],
  ['perde', DECOR],
  ['stor', DECOR],
  ['yatak-basligi', DECOR],
  ['monitor', DECOR],
  ['ses-sistemi', DECOR],
  // Listed, no living role (appliances, climate, bath fixtures, kitchen, office, garden, kids' play, building parts, surfaces, bundles).
  ...[
    'buzdolabi', 'firin', 'ocak', 'davlumbaz', 'bulasik-makinesi', 'mikrodalga', 'camasir-makinesi', 'kurutma-makinesi', 'su-sebili',
    'kucuk-ev-aleti', 'supurge',
    'klima', 'petek', 'kombi', 'termosifon', 'tavan-vantilatoru', 'vantilator',
    'klozet', 'dusakabin', 'kuvet', 'havlupan', 'batarya', 'lavabo',
    'tezgah', 'evye', 'yazi-tahtasi', 'bolme-paneli', 'bahce-mobilyasi', 'semsiye-tente', 'cocuk-mobilyasi',
    'bilgisayar-yazici', 'guvenlik-dedektor',
    'kapi', 'pencere', 'kornis',
    'boya', 'parke', 'fayans', 'duvar-kagidi',
    'set',
  ].map((slug) => [slug, OUT_OF_SCOPE] as const),
];

function freezeEntry(entry: RegistryEntry): RegistryEntry {
  return Object.freeze({ ...entry, roles: Object.freeze([...entry.roles]) });
}

/** Slug -> intrinsic candidate roles and sub-classes. Frozen; insertion order = `ROWS` order. */
export const ROLE_REGISTRY: Readonly<Record<string, RegistryEntry>> = Object.freeze(
  Object.fromEntries(ROWS.map(([slug, entry]) => [slug, freezeEntry(entry)])),
);

/** Registry slugs that are not CATEGORY_TREE leaves: the validator's `productKind` knows them (validation.ts RUG/CHAIR/TABLE_CATEGORIES). */
export const VALIDATOR_ONLY_SLUGS: readonly string[] = Object.freeze(['bar-taburesi', 'kilim', 'masa', 'paspas']);

/** The seat roles (a row with any of them is a seat). */
export const SEAT_ROLES: ReadonlySet<Role> = new Set(['viewerSeat', 'conversationSeat', 'readingSeat', 'diningSeat', 'workSeat']);

/** The registry row of a slug, or undefined (unregistered: the heuristics decide). */
export function roleEntryOf(slug: string): RegistryEntry | undefined {
  return Object.prototype.hasOwnProperty.call(ROLE_REGISTRY, slug) ? ROLE_REGISTRY[slug] : undefined;
}

/** Whether a registry row has any seat role. */
export const isSeatEntry = (entry: RoleEntry): boolean => entry.roles.some((r) => SEAT_ROLES.has(r));

/** The registry slugs whose row satisfies `predicate`, in registry order. */
export function populationOf(predicate: (entry: RegistryEntry, slug: string) => boolean): readonly string[] {
  return Object.freeze(Object.entries(ROLE_REGISTRY).filter(([slug, entry]) => predicate(entry, slug)).map(([slug]) => slug));
}

const seatClassIn = (...classes: NonNullable<RoleEntry['seatClass']>[]) => (e: RoleEntry) =>
  e.seatClass !== undefined && classes.includes(e.seatClass);

/**
 * Named slug populations, derived from registry predicates (design 1.5). Legacy names they replace (B2), pinned in roles.parity.test.ts:
 *   sofa           groups.ts SOFAS, effective.ts SOFA_SLUGS, seatingArchetypes.ts SOFA_SLUGS, rules/tv.ts SOFA_SLUGS, living-guard SOFAS
 *   seatingAll     seatingArchetypes/rules/tv/rugCoversSeats SEAT_SLUGS, orphanCoffee SEAT_SLUGS, LAYOUT_KIND_SLUGS.seating (as a set)
 *   livingSeat4    rules/allSeatsView SEAT_SLUGS, rules/zones SOFA_SLUGS, accentPlacement SEAT_SLUGS
 *   seatingMember  groups.ts SEATING_MEMBERS, effective.ts ARMCHAIRS
 *   armchair       groups.ts ARMCHAIRS
 *   diningTable    groups.ts DINING_TABLES
 *   diningSeatApi  the API's dining-chair pair (sandalye, misafir-sandalyesi)
 *   desk           groups.ts DESKS;  pendant  groups.ts PENDANTS;  coffee  effective.ts COFFEE_TABLES;  tvAny  rules/evaluate TV_SLUGS
 */
export const POPULATIONS = Object.freeze({
  sofa: populationOf(seatClassIn('sofa')),
  seatingAll: populationOf(seatClassIn('sofa', 'armchair', 'pouf')),
  livingSeat4: populationOf(seatClassIn('sofa', 'armchair')),
  seatingMember: populationOf(seatClassIn('armchair', 'pouf')),
  armchair: populationOf(seatClassIn('armchair')),
  diningTable: populationOf((e) => e.anchorOf === 'dining'),
  diningSeatApi: populationOf(seatClassIn('chair')),
  desk: populationOf((e) => e.anchorOf === 'work'),
  pendant: populationOf((e) => e.lightingClass === 'pendant'),
  coffee: populationOf((e) => e.supportClass === 'coffee'),
  tvAny: populationOf((e) => e.focalKind === 'tv'),
});
export type PopulationName = keyof typeof POPULATIONS;

/** The same populations as Sets (legacy callers use `.has`). */
export const POPULATION_SETS: { readonly [K in PopulationName]: ReadonlySet<string> } = Object.freeze(
  Object.fromEntries(Object.entries(POPULATIONS).map(([name, slugs]) => [name, new Set(slugs)])) as unknown as Record<PopulationName, ReadonlySet<string>>,
);
