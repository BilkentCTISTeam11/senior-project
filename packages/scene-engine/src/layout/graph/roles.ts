/**
 * AI-33 Phase 2, agent B (B1): the functional role registry (design phase2/design.md 1.2-1.6).
 *
 * `ROLE_REGISTRY` says, per category slug, which FUNCTIONAL roles an item of that slug CAN play (intrinsic candidates, preference order).
 * It never says which role it DOES play: that is contextual and decided once by binding (graph/bind.ts -> `RoleAssignment`). A koltuk is a
 * viewerSeat in a TV group, a conversationSeat in a conversation group and a readingSeat in a reading corner; a tv-unitesi is the focal
 * when a group binds it, otherwise storage.
 *
 * `POPULATIONS` are the named slug lists the legacy modules typed out by hand (groups.ts, effective.ts, seatingArchetypes.ts, rules/*,
 * orphanCoffee.ts, accentPlacement.ts, API tables). Each is DERIVED from a registry predicate; B2 re-pointed the legacy tables to them and
 * roles.parity.test.ts pins every population (order included) to a literal copy of its former legacy table.
 *
 * The registry DATA (rows, populations) lives in ./registry (a types-only leaf, so legacy modules can import it without a cycle) and is
 * re-exported here unchanged. Import rule (design 1.6, risk 3; pinned by roles.test.ts): only ../kinds, ../../validation, ../../itemDims,
 * ../designStandards (types), ./types and ./registry. Every dims read goes through `itemDims(item, products)`, never a product-keyed lookup
 * (itemDims.guard.test.ts).
 */
import { itemDims } from '../../itemDims';
import { productKind, type ProductDims } from '../../validation';
import { layoutKinds, useZoneSpec } from '../kinds';
import { roleEntryOf, SEAT_ROLES } from './registry';
import type { Capabilities, CandidateRoles, CapabilityItem, Role } from './types';

export {
  ROLE_REGISTRY, VALIDATOR_ONLY_SLUGS, POPULATIONS, POPULATION_SETS, roleEntryOf, isSeatEntry, populationOf,
  type LightingClass, type RegistryEntry, type PopulationName,
} from './registry';

/** Roles whose items have a meaningful front (local +Z): seats, focals, storage, and surfaces you use from one side. */
const FRONT_ROLES: ReadonlySet<Role> = new Set([...SEAT_ROLES, 'focal', 'storage', 'workSurface', 'sleepingSurface']);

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
