/**
 * AI-33 Phase 2, agent B (B1): the functional role registry (design phase2/design.md 1.2-1.6).
 *
 * `ROLE_REGISTRY` says, per category slug, which FUNCTIONAL roles an item of that slug CAN play (intrinsic candidates, preference order).
 * It never says which role it DOES play: that is contextual and decided once by binding (graph/bind.ts -> `RoleAssignment`). A koltuk is a
 * viewerSeat in a TV group, a conversationSeat in a conversation group and a readingSeat in a reading corner; a tv-unitesi is the focal
 * when a group binds it, otherwise storage.
 *
 * `POPULATIONS` are the named slug lists the legacy modules type out by hand today (groups.ts, effective.ts, seatingArchetypes.ts,
 * rules/*, orphanCoffee.ts, accentPlacement.ts). Each is DERIVED from a registry predicate, never typed out again; roles.parity.test.ts
 * pins every one of them to a literal copy of its legacy table, so the later re-point (B2) cannot drift.
 *
 * Import rule (design 1.6, risk 3; pinned by roles.test.ts): only ../kinds, ../../validation, ../../itemDims, ../designStandards (types)
 * and ./types. groups.ts / effective.ts will import this module after B2, so anything else would create a cycle. Every dims read goes
 * through `itemDims(item, products)`, never a product-keyed lookup (itemDims.guard.test.ts).
 */
import { itemDims } from '../../itemDims';
import { productKind, type ProductDims } from '../../validation';
import { layoutKinds, useZoneSpec } from '../kinds';
import type { Capabilities, CandidateRoles, CapabilityItem, Role, RoleEntry } from './types';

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

const SEAT_ROLES: ReadonlySet<Role> = new Set(['viewerSeat', 'conversationSeat', 'readingSeat', 'diningSeat', 'workSeat']);
/** Roles whose items have a meaningful front (local +Z): seats, focals, storage, and surfaces you use from one side. */
const FRONT_ROLES: ReadonlySet<Role> = new Set([...SEAT_ROLES, 'focal', 'storage', 'workSurface', 'sleepingSurface']);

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

/**
 * Intrinsic capabilities of one item via `itemDims` (config / params honoured); undefined when the product is unknown. Reads only facts
 * that exist on `ProductDims` / `PlacedItem` (never the display name).
 */
export function capabilitiesOf(item: CapabilityItem, products: ReadonlyMap<string, ProductDims>): Capabilities | undefined {
  const dims = itemDims(item, products);
  if (!dims) return undefined;
  const slug = dims.categorySlug ?? '';
  const entry = roleEntryOf(slug);
  const placedAnchor = item.anchor;
  const kinds = layoutKinds(dims, placedAnchor);
  const validatorKind = productKind(dims, placedAnchor);
  const useZone = useZoneSpec(dims, placedAnchor);
  const hasFront = (entry?.roles.some((r) => FRONT_ROLES.has(r)) ?? false) || kinds.includes('wallHugging');
  return {
    slug,
    registered: entry !== undefined,
    w: dims.width,
    d: dims.depth,
    h: dims.height,
    area: dims.width * dims.depth,
    placedAnchor,
    anchors: Object.freeze([...(dims.allowedAnchors ?? [dims.anchorType])]),
    catalogueAnchor: dims.anchorType,
    validatorKind,
    layoutKinds: Object.freeze(kinds),
    flat: validatorKind === 'rug',
    carries: dims.carriesItems === true,
    softHost: (dims.softHostGuests?.length ?? 0) > 0,
    needsSupport: dims.anchorType === 'SURFACE',
    fixture: dims.fixtureType !== undefined && dims.fixtureType !== 'NONE',
    hasFront,
    ...(useZone ? { useZone } : {}),
  };
}

/** Heuristic support-surface height band (design 1.3 rule 5): from a low side table up to a counter-height cart. */
export const HEURISTIC_SUPPORT_MIN_H = 0.35;
export const HEURISTIC_SUPPORT_MAX_H = 1.1;

/**
 * Candidate roles for a node. A registered slug gets its registry row (confidence `registry`; an out-of-scope row is `['unknown']` with
 * `unknown: 'outOfScope'`). An unregistered slug falls back to the dims/anchor heuristics (design 1.3), first match wins:
 *   1. flat (validator rug)                                   -> floorCovering
 *   2. needs a host (catalogue anchor SURFACE)                -> decor
 *   3. placed on CEILING / WALL and a real fixture            -> lighting
 *   4. FLOOR and wallHugging (tall, shallow)                  -> storage
 *   5. FLOOR, carries items, 0.35 m <= h <= 1.1 m             -> supportSurface (no supportClass)
 *   6. otherwise                                              -> unknown ('unclassified')
 * A heuristic never yields a seat, focal, dining or sleeping surface, so an unknown item cannot create a floor-tier violation.
 */
export function candidateRoles(caps: Capabilities): CandidateRoles {
  const entry = caps.registered ? roleEntryOf(caps.slug) : undefined;
  if (entry)
    return { roles: [...entry.roles], confidence: 'registry', ...(entry.unknown ? { unknown: entry.unknown } : {}), entry };
  const heuristic = (role: Role): CandidateRoles => ({ roles: [role], confidence: 'heuristic' });
  if (caps.flat) return heuristic('floorCovering');
  if (caps.needsSupport) return heuristic('decor');
  if ((caps.placedAnchor === 'CEILING' || caps.placedAnchor === 'WALL') && caps.fixture) return heuristic('lighting');
  if (caps.placedAnchor === 'FLOOR' && caps.layoutKinds.includes('wallHugging')) return heuristic('storage');
  if (caps.placedAnchor === 'FLOOR' && caps.carries && caps.h >= HEURISTIC_SUPPORT_MIN_H && caps.h <= HEURISTIC_SUPPORT_MAX_H)
    return heuristic('supportSurface');
  return { roles: ['unknown'], confidence: 'heuristic', unknown: 'unclassified' };
}
