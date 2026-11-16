/**
 * MOD-1a §3 — modular compositions (modular sofas): the catalogue map, the join solver that lays a composition out
 * from its frozen revision, the configurator helpers, and the `COMPOSITION_*` validation codes with their
 * new/unchanged severities. Pure; no I/O.
 *
 * Frame and join maths follow MOD-00 §3.2 and the reference solver `tools/modular-survey/joins.py`: a module's origin
 * is its footprint centre, +Z is its front and LEFT is −X. A child is rotated so that its connector's outward normal
 * points opposite the parent's, then translated so the two connector points coincide. Rotations are about +Y in the
 * scene's convention (`footprintCorners`), in radians, normalised to (−π, π].
 */
import {
  FREE_MODULE_KINDS,
  MODULAR_LIMITS,
  MODULE_TYPES_BY_KIND,
  ModularSystemRevPayloadSchema,
  type Composition,
  type CompositionModule,
  type CompositionPose,
  type ModularConnector,
  type ModularModule,
  type ModularModuleType,
  type ModularSystemKind,
  type ModularSystemRevPayload,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import {
  aabbOf,
  clampFootprintToPolygon,
  convexPolygonsOverlap,
  footprintCorners,
  footprintInsidePolygon,
  placedItemRotationY,
  type Footprint,
} from './geometry';
import { snapFootprintToWalls } from './snap';
import { clampFootprintClear } from './structureClamp';
import { structureCorners, structureFaces } from './structures';
import type { GeometricSize } from './geometricSize';
import { itemDims } from './itemDims';
import { floorElevationAt, footprintTouchesBothLevels } from './raisedAreas';
import { isCustomFurnitureItem } from './customFurniture';
import type { PlacementIssue, Severity } from './validation';

// ───────────────────────────── default connectors ─────────────────────────────

/**
 * MOD-00 §3.2 / MOD-2 §3.3 default connectors for a module type and footprint: stable keys `l`/`r`/`f`, side
 * connectors on the back edge, FRONT carries `mates`. The admin form recomputes connectors from this; nothing else
 * computes connector positions. MOD-9: storage modules use the `'storage'` profile (cosmetic: it only has to match within
 * one series); `UNIT` joins like `ARMLESS`, `CORNER_UNIT` like `CORNER`.
 */
export function defaultConnectors(
  type: ModularModuleType,
  footprint: { w: number; d: number },
  profile = type === 'UNIT' || type === 'CORNER_UNIT' ? 'storage' : 'seat',
): ModularConnector[] {
  const { w, d } = footprint;
  const left: ModularConnector = { key: 'l', x: -w / 2, z: -d / 2, side: 'LEFT', profile };
  const right: ModularConnector = { key: 'r', x: w / 2, z: -d / 2, side: 'RIGHT', profile };
  switch (type) {
    case 'ARM_LEFT': return [right];
    case 'ARM_RIGHT': return [left];
    // MOD-7 7c: a console / table module joins on both sides like an armless seat (mid-run or at an end).
    // MOD-9: a storage unit joins on both sides at any height.
    case 'ARMLESS':
    case 'CHAISE':
    case 'CONSOLE':
    case 'UNIT': return [left, right];
    case 'CORNER':
    case 'CORNER_UNIT': return [left, { key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile, mates: 'LEFT' }];
    case 'CORNER_SOFA_LEFT': return [{ key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile, mates: 'LEFT' }];
    case 'CORNER_SOFA_RIGHT': return [{ key: 'f', x: -w / 2, z: d / 2, side: 'FRONT', profile, mates: 'RIGHT' }];
    case 'OTTOMAN': return [];
  }
}

// ───────────────────────────── catalogue ─────────────────────────────

export type ModularSystemStatus = 'DRAFT' | 'ACTIVE' | 'HIDDEN';

/** The product (and variant) a `(moduleKey, finishKey)` pair maps to. */
export interface ModularMappingTarget {
  productId: string;
  variantId: string | null;
}

/** `${moduleKey}|${finishKey}` → product; filtered to the products the reader may see. */
export type ModularMapping = ReadonlyMap<string, ModularMappingTarget>;
export const modularMappingKey = (moduleKey: string, finishKey: string): string => `${moduleKey}|${finishKey}`;

export interface ModularCatalogEntry {
  status: ModularSystemStatus;
  /** MOD-9: the system kind (immutable); `SOFA` when the source row does not say. */
  kind: ModularSystemKind;
  vendorId: string;
  currentRev: number;
  /** The loaded revisions (the pinned ones and the current one), by `rev`, whatever the system status. */
  revisions: ReadonlyMap<number, ModularSystemRevPayload>;
  mapping: ModularMapping;
}

/** Modular systems by system id. */
export type ModularCatalog = ReadonlyMap<string, ModularCatalogEntry>;

/** The rows a catalogue is built from. */
export interface ModularCatalogSource {
  /** MOD-9: `kind` absent = `SOFA` (sources older than the storage kind). */
  systems: readonly { id: string; status: ModularSystemStatus; kind?: ModularSystemKind; vendorId: string; currentRev: number }[];
  revisions: readonly { systemId: string; rev: number; payload: unknown }[];
  mapping: readonly { systemId: string; moduleKey: string; finishKey: string; productId: string; variantId: string | null }[];
}

export interface DroppedModularRevision {
  systemId: string;
  rev: number;
  reason: string;
}

/**
 * One catalogue from the rows. A revision whose payload does not parse is left out (a composition pinned to it is
 * then treated as unknown, never guessed) and reported through `onDropped`.
 */
export function modularCatalogOf(
  source: ModularCatalogSource,
  onDropped?: (dropped: DroppedModularRevision) => void,
): ModularCatalog {
  const revisions = new Map<string, Map<number, ModularSystemRevPayload>>();
  for (const row of source.revisions) {
    const parsed = ModularSystemRevPayloadSchema.safeParse(row.payload);
    if (!parsed.success) {
      onDropped?.({ systemId: row.systemId, rev: row.rev, reason: parsed.error.issues[0]?.message ?? 'invalid payload' });
      continue;
    }
    const byRev = revisions.get(row.systemId) ?? new Map<number, ModularSystemRevPayload>();
    byRev.set(row.rev, parsed.data);
    revisions.set(row.systemId, byRev);
  }
  const mappings = new Map<string, Map<string, ModularMappingTarget>>();
  for (const row of source.mapping) {
    const map = mappings.get(row.systemId) ?? new Map<string, ModularMappingTarget>();
    map.set(modularMappingKey(row.moduleKey, row.finishKey), { productId: row.productId, variantId: row.variantId });
    mappings.set(row.systemId, map);
  }
  const catalog = new Map<string, ModularCatalogEntry>();
  for (const system of source.systems)
    catalog.set(system.id, {
      status: system.status,
      kind: system.kind ?? 'SOFA',
      vendorId: system.vendorId,
      currentRev: system.currentRev,
      revisions: revisions.get(system.id) ?? new Map(),
      mapping: mappings.get(system.id) ?? new Map(),
    });
  return catalog;
}

// ───────────────────────────── finishes ─────────────────────────────

type FinishShape = Pick<Composition, 'finishKey' | 'modules'>;

/** A module's effective finish: its override, else the composition's. */
export const effectiveFinish = (comp: Pick<Composition, 'finishKey'>, module: Pick<CompositionModule, 'finishKey'>): string =>
  module.finishKey ?? comp.finishKey;

const withoutFinish = (module: CompositionModule): CompositionModule => {
  if (module.finishKey === undefined) return module;
  const { finishKey: _finishKey, ...rest } = module;
  return rest;
};

/**
 * MOD-00 §4.1: clears every override equal to the group finish, and promotes the key when every module overrides to
 * the same one. Idempotent; returns the same object when nothing changes.
 */
export function normaliseComposition<T extends FinishShape>(comp: T): T {
  const overrides = comp.modules.map((m) => m.finishKey);
  const first = overrides[0];
  if (first !== undefined && first !== comp.finishKey && overrides.every((k) => k === first))
    return { ...comp, finishKey: first, modules: comp.modules.map(withoutFinish) };
  if (!comp.modules.some((m) => m.finishKey === comp.finishKey)) return comp;
  return { ...comp, modules: comp.modules.map((m) => (m.finishKey === comp.finishKey ? withoutFinish(m) : m)) };
}

/** The first finish of the revision (revision order) that maps `moduleKey`, if any. */
function firstMappedFinish(rev: ModularSystemRevPayload, moduleKey: string, mapping: ModularMapping): string | undefined {
  return rev.finishes.find((f) => mapping.has(modularMappingKey(moduleKey, f.key)))?.key;
}

/** The override a new module needs under `groupFinish`: none when mapped, else the first mapped finish; null = none maps. */
function finishFor(
  rev: ModularSystemRevPayload,
  moduleKey: string,
  groupFinish: string,
  mapping: ModularMapping,
): { finishKey?: string } | null {
  if (mapping.has(modularMappingKey(moduleKey, groupFinish))) return {};
  const first = firstMappedFinish(rev, moduleKey, mapping);
  return first === undefined ? null : { finishKey: first };
}

export type ModularEdit<T> = { ok: true; comp: T } | { ok: false; reason: string };

/**
 * MOD-00 §4.2: sets the group finish and clears the override of every module mapped for it; a module without that
 * mapping keeps its current effective finish as an explicit override and is listed in `skipped`. Products only, never
 * transforms. Refused (`unmapped-finish`) only when no module is mapped for `finishKey`.
 */
export function swapFinish<T extends FinishShape>(
  comp: T,
  finishKey: string,
  mapping: ModularMapping,
): { ok: true; comp: T; skipped: string[] } | { ok: false; reason: string } {
  const mapped = (m: CompositionModule) => mapping.has(modularMappingKey(m.moduleKey, finishKey));
  if (!comp.modules.some(mapped)) return { ok: false, reason: 'unmapped-finish' };
  const skipped: string[] = [];
  const modules = comp.modules.map((m) => {
    if (mapped(m)) return withoutFinish(m);
    skipped.push(m.itemId);
    return { ...m, finishKey: effectiveFinish(comp, m) };
  });
  return { ok: true, comp: normaliseComposition({ ...comp, finishKey, modules }), skipped };
}

/**
 * MOD-00 §4.2 (D9): sets (`finishKey`) or clears (`null`) one member's override. Refused when `(moduleKey, finishKey)`
 * has no mapping (`unmapped`), or, for `null`, when the group finish has none for that module (`unmapped-group`).
 */
export function setModuleFinish<T extends FinishShape>(
  comp: T,
  itemId: string,
  finishKey: string | null,
  mapping: ModularMapping,
): ModularEdit<T> {
  const module = comp.modules.find((m) => m.itemId === itemId);
  if (!module) return { ok: false, reason: 'unknown-module' };
  if (finishKey === null) {
    if (!mapping.has(modularMappingKey(module.moduleKey, comp.finishKey))) return { ok: false, reason: 'unmapped-group' };
  } else if (!mapping.has(modularMappingKey(module.moduleKey, finishKey))) return { ok: false, reason: 'unmapped' };
  const modules = comp.modules.map((m) =>
    m !== module ? m : finishKey === null ? withoutFinish(m) : { ...m, finishKey },
  );
  return { ok: true, comp: normaliseComposition({ ...comp, modules }) };
}

// ───────────────────────────── joins and layout ─────────────────────────────

export interface ModuleTransform {
  x: number;
  z: number;
  rotationY: number;
}

export type CompositionLayout =
  | { ok: true; transforms: Map<string, ModuleTransform> }
  | { ok: false; reasons: string[] };

const NORMAL: Record<ModularConnector['side'], Vec2> = { LEFT: [-1, 0], RIGHT: [1, 0], FRONT: [0, 1] };

/** The scene's rotation about +Y (`footprintCorners`): (x, z) → (x cos t + z sin t, −x sin t + z cos t). */
const rotate = (t: number, [x, z]: Vec2): Vec2 => {
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [x * c + z * s, -x * s + z * c];
};

/** An angle in (−π, π]. */
export function normaliseAngle(angle: number): number {
  let a = angle % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  else if (a > Math.PI) a -= 2 * Math.PI;
  return a === 0 ? 0 : a;
}

/**
 * MOD-00 §3.2 polarity: LEFT joins RIGHT (and back) on the same profile; a FRONT connector joins only the side its
 * `mates` names, on the same profile; same-side joins never.
 */
export function connectorsMate(a: ModularConnector, b: ModularConnector): boolean {
  if (a.profile !== b.profile) return false;
  if (a.side === 'FRONT') return b.side !== 'FRONT' && a.mates === b.side;
  if (b.side === 'FRONT') return b.mates === a.side;
  return a.side !== b.side;
}

/**
 * The transform of the module whose connector `other` joins `known`'s connector `knownConnector`. Symmetric, so it
 * places a child from its parent and a parent from its child alike.
 */
function joinedTransform(known: ModuleTransform, knownConnector: ModularConnector, other: ModularConnector): ModuleTransform {
  const n = rotate(known.rotationY, NORMAL[knownConnector.side]);
  const want: Vec2 = [-n[0], -n[1]];
  const nc = NORMAL[other.side];
  const t = -Math.atan2(nc[0] * want[1] - nc[1] * want[0], nc[0] * want[0] + nc[1] * want[1]);
  const p = rotate(known.rotationY, [knownConnector.x, knownConnector.z]);
  const c = rotate(t, [other.x, other.z]);
  return { x: known.x + p[0] - c[0], z: known.z + p[1] - c[1], rotationY: normaliseAngle(t) };
}

/** MOD-7 7b: `local` (a pose in `frame`'s local frame) in the frame's parent (world) frame. */
function composePose(frame: ModuleTransform, local: Pick<ModuleTransform, 'x' | 'z' | 'rotationY'>): ModuleTransform {
  const [x, z] = rotate(frame.rotationY, [local.x, local.z]);
  return { x: frame.x + x, z: frame.z + z, rotationY: normaliseAngle(frame.rotationY + local.rotationY) };
}

/** MOD-7 7b: the inverse of `composePose`: `world` expressed in `frame`'s local frame. */
function relativePose(frame: ModuleTransform, world: ModuleTransform): ModuleTransform {
  const [x, z] = rotate(-frame.rotationY, [world.x - frame.x, world.z - frame.z]);
  return { x, z, rotationY: normaliseAngle(world.rotationY - frame.rotationY) };
}

/** 1 mm, without a negative zero. */
const mm = (v: number): number => Math.round(v * 1000) / 1000 || 0;

/** MOD-7 7b: a pose as stored: x and z rounded to 1 mm and bounded to ±`MODULAR_LIMITS.pose`, the angle in (−π, π]. */
export function roundPose(pose: CompositionPose): CompositionPose {
  const bound = (v: number) => mm(Math.min(MODULAR_LIMITS.pose, Math.max(-MODULAR_LIMITS.pose, v)));
  return { x: bound(pose.x), z: bound(pose.z), rotationY: normaliseAngle(pose.rotationY) };
}

/** MOD-7 7b: whether a composition member is a free (posed) module. */
export const isFreeMember = (m: Pick<CompositionModule, 'pose'>): boolean => m.pose !== undefined;

/** One join: `child` attaches with its `childConnector` to `parent`'s `parentConnector`. */
interface Join {
  child: string;
  childConnector: string;
  parent: string;
  parentConnector: string;
}

type ShapeOf = Pick<Composition, 'anchorItemId' | 'modules'>;

const REASON_ORDER = ['anchor', 'chain', 'max-modules', 'key', 'free', 'finish', 'polarity'];
const ordered = (reasons: Iterable<string>): string[] => {
  const set = new Set(reasons);
  return [...REASON_ORDER.filter((r) => set.has(r)), ...[...set].filter((r) => !REASON_ORDER.includes(r)).sort()];
};

/**
 * §3.1 steps 1–2, catalogue-free: the anchor is a module (`anchor`); every `toItemId` is another module of this
 * composition, every `(itemId, connector)` is used at most once, exactly one module has no `attach`, and the joins form
 * one path (a head with two children allowed) (`chain`).
 * MOD-7 7b: a posed (free) member stands outside the path: it has no `attach`, nothing attaches to it, it is neither the
 * anchor nor `modules[0]` (the walk starts there), and at most `MODULAR_LIMITS.freeModules` members are posed (`chain`).
 */
function chainShape(comp: ShapeOf): { reasons: string[]; joins: Join[] } {
  const reasons = new Set<string>();
  const ids = new Set(comp.modules.map((m) => m.itemId));
  if (ids.size !== comp.modules.length) reasons.add('chain');
  if (!ids.has(comp.anchorItemId)) reasons.add('anchor');
  const posed = new Set(comp.modules.filter((m) => m.pose !== undefined).map((m) => m.itemId));
  if (posed.size > MODULAR_LIMITS.freeModules || posed.has(comp.anchorItemId) || comp.modules[0]?.pose !== undefined) reasons.add('chain');
  const joined = new Set([...ids].filter((id) => !posed.has(id)));
  const used = new Set<string>();
  const joins: Join[] = [];
  const degree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  let heads = 0;
  for (const m of comp.modules) {
    if (m.pose !== undefined) {
      if (m.attach) reasons.add('chain');
      continue;
    }
    if (!m.attach) {
      heads++;
      continue;
    }
    const { toItemId, toConnector, connector } = m.attach;
    if (!joined.has(toItemId) || toItemId === m.itemId) {
      reasons.add('chain');
      continue;
    }
    for (const end of [JSON.stringify([m.itemId, connector]), JSON.stringify([toItemId, toConnector])]) {
      if (used.has(end)) reasons.add('chain');
      used.add(end);
    }
    joins.push({ child: m.itemId, childConnector: connector, parent: toItemId, parentConnector: toConnector });
    for (const [a, b] of [[m.itemId, toItemId], [toItemId, m.itemId]] as const) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
    }
  }
  if (heads !== 1 || [...degree.values()].some((d) => d > 2)) reasons.add('chain');
  if (!reasons.has('chain')) {
    const start = comp.modules[0]!.itemId;
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length)
      for (const next of adjacency.get(queue.shift()!) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    if (seen.size !== joined.size || joins.length !== joined.size - 1) reasons.add('chain');
  }
  return { reasons: ordered(reasons), joins };
}

/** The catalogue-free shape reasons of a composition (`anchor`, `chain`). */
export const compositionShapeReasons = (comp: ShapeOf): string[] => chainShape(comp).reasons;

/**
 * §3.1: every member's transform from the frozen revision only (never product dims). The anchor sits at the group
 * transform and the chain is walked both ways from it. Reasons: `anchor`, `chain` (shape), `max-modules`, `key`
 * (unknown module or connector key), `free` (MOD-7 7b: a `free` module without a pose, or a pose on a module that is not
 * `free`) and `polarity` (same side, profile mismatch or unmatched `mates`). A posed member sits at anchor ∘ pose.
 */
export function layoutComposition(
  comp: Pick<Composition, 'anchorItemId' | 'modules' | 'position' | 'rotationY'>,
  rev: ModularSystemRevPayload,
): CompositionLayout {
  const { reasons: shape, joins } = chainShape(comp);
  const reasons = new Set(shape);
  if (comp.modules.length > rev.rules.maxModules) reasons.add('max-modules');
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  const moduleOf = new Map<string, ModularModule>();
  for (const m of comp.modules) {
    const def = defs.get(m.moduleKey);
    if (def) moduleOf.set(m.itemId, def);
    else reasons.add('key');
    if (def && (def.free === true) !== (m.pose !== undefined)) reasons.add('free');
  }
  const connectorOf = (itemId: string, key: string) => moduleOf.get(itemId)?.connectors.find((c) => c.key === key);
  for (const join of joins) {
    if (!moduleOf.has(join.child) || !moduleOf.has(join.parent)) continue;
    const a = connectorOf(join.parent, join.parentConnector);
    const b = connectorOf(join.child, join.childConnector);
    if (!a || !b) reasons.add('key');
    else if (!connectorsMate(a, b)) reasons.add('polarity');
  }
  if (reasons.size) return { ok: false, reasons: ordered(reasons) };

  const transforms = new Map<string, ModuleTransform>([
    [comp.anchorItemId, { x: comp.position.x, z: comp.position.z, rotationY: normaliseAngle(comp.rotationY) }],
  ]);
  const queue = [comp.anchorItemId];
  while (queue.length) {
    const id = queue.shift()!;
    const known = transforms.get(id)!;
    for (const join of joins) {
      const forward = join.parent === id && !transforms.has(join.child);
      const backward = join.child === id && !transforms.has(join.parent);
      if (!forward && !backward) continue;
      const next = forward ? join.child : join.parent;
      const transform = forward
        ? joinedTransform(known, connectorOf(join.parent, join.parentConnector)!, connectorOf(join.child, join.childConnector)!)
        : joinedTransform(known, connectorOf(join.child, join.childConnector)!, connectorOf(join.parent, join.parentConnector)!);
      transforms.set(next, transform);
      queue.push(next);
    }
  }
  const anchor = transforms.get(comp.anchorItemId)!;
  for (const m of comp.modules) if (m.pose) transforms.set(m.itemId, composePose(anchor, m.pose));
  return { ok: true, transforms };
}

export interface CompositionMemberBox extends Footprint {
  corners: Vec2[];
}

export interface CompositionBounds {
  /** The group's axis-aligned rectangle in world x/z. */
  rect: { minX: number; minZ: number; maxX: number; maxZ: number };
  /** Each member's oriented box from the frozen footprint. */
  members: Map<string, CompositionMemberBox>;
}

/**
 * MOD-1b §4: a mapped product's width and depth match its module's nominal footprint within this (1 cm). The API's and the
 * web admin's mapping check (`FOOTPRINT_TOLERANCE`) derive from it.
 */
export const MODULAR_FOOTPRINT_TOLERANCE = 0.01;

/**
 * MOD-7 7a-5: how far a member's product may reach past its module footprint on each side. A product is centred on its module
 * and at most `MODULAR_FOOTPRINT_TOLERANCE` larger, so half of that per side (5 mm). Group placement (wall snap, room clamp,
 * free spot, free-member drag) keeps this clearance from walls, columns and interior walls, because validation
 * (`ROOM_BOUNDARY`, `STRUCTURE_COLLISION`) checks the PRODUCT size: a group flush to a wall on its module footprints would
 * poke through it.
 */
export const MODULAR_WALL_CLEARANCE = MODULAR_FOOTPRINT_TOLERANCE / 2;

/**
 * The group rectangle and per-member boxes, or null when the composition does not lay out. MOD-7 7a-5: `options.pad` grows
 * every member box by that much on each side in the member's own axes (w and d + 2·pad, so a rotated member stays exact);
 * the rectangle is then the rectangle of the grown boxes.
 */
export function compositionBounds(
  comp: Pick<Composition, 'anchorItemId' | 'modules' | 'position' | 'rotationY'>,
  rev: ModularSystemRevPayload,
  options?: { pad?: number },
): CompositionBounds | null {
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) return null;
  const pad = options?.pad ?? 0;
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  const members = new Map<string, CompositionMemberBox>();
  for (const m of comp.modules) {
    const t = layout.transforms.get(m.itemId)!;
    const def = defs.get(m.moduleKey)!;
    const fp: Footprint = { cx: t.x, cz: t.z, width: def.footprint.w + 2 * pad, depth: def.footprint.d + 2 * pad, rotationY: t.rotationY };
    members.set(m.itemId, { ...fp, corners: footprintCorners(fp) });
  }
  return { rect: aabbOf([...members.values()].flatMap((b) => b.corners)), members };
}

/** Penetration beyond which two members overlap (touching faces are not an overlap). */
export const COMPOSITION_OVERLAP_TOLERANCE = 0.01;

/** Member pairs whose oriented boxes overlap by more than 1 cm. */
export function selfOverlaps(bounds: CompositionBounds): [string, string][] {
  const boxes = [...bounds.members.entries()];
  const pairs: [string, string][] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++)
      if (convexPolygonsOverlap(boxes[i]![1].corners, boxes[j]![1].corners, COMPOSITION_OVERLAP_TOLERANCE))
        pairs.push([boxes[i]![0], boxes[j]![0]]);
  return pairs;
}

// ───────────────────────────── chain helpers ─────────────────────────────

/** Parent connectors are tried RIGHT, FRONT, LEFT, so a chain reads left to right as seen from the front. */
const PARENT_PREFERENCE: ModularConnector['side'][] = ['RIGHT', 'FRONT', 'LEFT'];

/** The first legal join of `child` onto one of `parent`'s free connectors, or null. */
function joinOnto(parent: ModularModule, usedKeys: ReadonlySet<string>, child: ModularModule): { parent: string; child: string } | null {
  const free = parent.connectors
    .filter((c) => !usedKeys.has(c.key))
    .sort((a, b) => PARENT_PREFERENCE.indexOf(a.side) - PARENT_PREFERENCE.indexOf(b.side));
  for (const p of free) for (const c of child.connectors) if (connectorsMate(p, c)) return { parent: p.key, child: c.key };
  return null;
}

/** Module records for a chain of module keys, head first, each joined to the previous one. */
function chainModules(
  rev: ModularSystemRevPayload,
  chain: readonly string[],
  ids: () => string,
): { ok: true; modules: CompositionModule[] } | { ok: false; reason: string } {
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  const modules: CompositionModule[] = [];
  let previousUsed = new Set<string>();
  for (const [index, key] of chain.entries()) {
    const def = defs.get(key);
    if (!def) return { ok: false, reason: 'unknown-module' };
    const itemId = ids();
    if (index === 0) {
      modules.push({ itemId, moduleKey: key });
      continue;
    }
    const parent = modules[index - 1]!;
    const join = joinOnto(defs.get(parent.moduleKey)!, previousUsed, def);
    if (!join) return { ok: false, reason: 'no-join' };
    modules.push({ itemId, moduleKey: key, attach: { toItemId: parent.itemId, toConnector: join.parent, connector: join.child } });
    previousUsed = new Set([join.child]);
  }
  return { ok: true, modules };
}

/** A composition before it is pinned to a system revision (the caller adds `systemId` and `systemRev`). */
export type CompositionDraft = Omit<Composition, 'systemId' | 'systemRev'>;

/**
 * MOD-00 §4.2: a preset as a composition at the origin, head = anchor. `ids` mints the composition id first, then
 * one item id per module in chain order, so the result is deterministic in tests. A module with no mapping for
 * `finishKey` gets the first mapped finish (revision order) as an override.
 */
export function presetToComposition(
  rev: ModularSystemRevPayload,
  presetKey: string,
  finishKey: string,
  mapping: ModularMapping,
  ids: () => string,
): ModularEdit<CompositionDraft> {
  const preset = rev.presets.find((p) => p.key === presetKey);
  if (!preset) return { ok: false, reason: 'unknown-preset' };
  if (!rev.finishes.some((f) => f.key === finishKey)) return { ok: false, reason: 'unknown-finish' };
  if (preset.chain.length > rev.rules.maxModules) return { ok: false, reason: 'max-modules' };
  const id = ids();
  const chain = chainModules(rev, preset.chain, ids);
  if (!chain.ok) return chain;
  const modules: CompositionModule[] = [];
  for (const m of chain.modules) {
    const finish = finishFor(rev, m.moduleKey, finishKey, mapping);
    if (!finish) return { ok: false, reason: 'unmapped-module' };
    modules.push({ ...m, ...finish });
  }
  const comp: CompositionDraft = {
    id, finishKey, anchorItemId: modules[0]!.itemId, position: { x: 0, z: 0 }, rotationY: 0, modules,
  };
  return { ok: true, comp: normaliseComposition(comp) };
}

/** A requested finish that exists in the revision but is not mapped for that module, and the finish it got instead. */
export interface ChainFinishFallback {
  moduleKey: string;
  requested: string;
  used: string;
}

/**
 * Orientation check for attaching `child` after `parent`: the mating (parent connector, child connector) pairs over the
 * parent's free connectors. Convention (documented, not ambiguity): a chain is listed LEFT TO RIGHT, so when a parent
 * offers only side connectors, its RIGHT connector wins over its LEFT one. Everything else with more than one
 * candidate is ambiguous: a FRONT turn against a side join, several RIGHT/FRONT/LEFT pairs on the chosen connector,
 * or child-side ties (the child could join the parent connector with two of its own connectors).
 */
function attachCandidates(parent: ModularModule, used: ReadonlySet<string>, child: ModularModule): 'none' | 'ambiguous' | 'ok' {
  const pairs: { parent: ModularConnector; child: ModularConnector }[] = [];
  for (const p of parent.connectors)
    if (!used.has(p.key)) for (const c of child.connectors) if (connectorsMate(p, c)) pairs.push({ parent: p, child: c });
  if (!pairs.length) return 'none';
  const front = pairs.filter((x) => x.parent.side === 'FRONT');
  if (front.length && front.length !== pairs.length) return 'ambiguous';
  if (front.length) return front.length === 1 ? 'ok' : 'ambiguous';
  const right = pairs.filter((x) => x.parent.side === 'RIGHT');
  const chosen = right.length ? right : pairs;
  return chosen.length === 1 ? 'ok' : 'ambiguous';
}

/**
 * MOD-3 §2.3: the ONE rebuild path for a `?compose=` draft, same revision or not. A straight chain listed LEFT TO
 * RIGHT, head first, each module attached at the previous module's free connector exactly as `appendModule` does
 * (the parent's RIGHT connector is preferred over its LEFT one; that convention is not ambiguity). Unknown module
 * keys are dropped first (listed in `dropped`, and not counted towards `maxModules`). A requested finish that is
 * mapped is kept as an override; an unknown finish key falls back silently like `presetToComposition` (group finish,
 * else the first mapped one); a finish that exists but is not mapped for the module is reported in `fallbacks`.
 * Refused as `ambiguous` when a module has more than one way to attach (a corner turn against a side join, or a tie
 * on the child's own connectors), `no-attach` when it joins nowhere, and with `appendModule`/`presetToComposition`
 * reasons otherwise (`max-modules`, `unmapped-module`, `unknown-finish`, `empty`).
 */
export function compositionFromChain(
  rev: ModularSystemRevPayload,
  chain: ReadonlyArray<{ moduleKey: string; finishKey?: string }>,
  groupFinish: string,
  mapping: ModularMapping,
  ids: () => string,
): { ok: true; comp: CompositionDraft; dropped: string[]; fallbacks: ChainFinishFallback[] } | { ok: false; reason: string } {
  if (!rev.finishes.some((f) => f.key === groupFinish)) return { ok: false, reason: 'unknown-finish' };
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  const dropped: string[] = [];
  const kept = chain.filter((c) => {
    if (defs.has(c.moduleKey)) return true;
    dropped.push(c.moduleKey);
    return false;
  });
  if (!kept.length) return { ok: false, reason: 'empty' };
  if (kept.length > rev.rules.maxModules) return { ok: false, reason: 'max-modules' };
  const id = ids();
  const head = kept[0]!;
  const headFinish = finishFor(rev, head.moduleKey, groupFinish, mapping);
  if (!headFinish) return { ok: false, reason: 'unmapped-module' };
  const headId = ids();
  let comp: CompositionDraft = {
    id, finishKey: groupFinish, anchorItemId: headId, position: { x: 0, z: 0 }, rotationY: 0,
    modules: [{ itemId: headId, moduleKey: head.moduleKey, ...headFinish }],
  };
  const fallbacks: ChainFinishFallback[] = [];
  const withRequested = (c: CompositionDraft, itemId: string, requested: string | undefined): CompositionDraft => {
    if (requested === undefined || !rev.finishes.some((f) => f.key === requested)) return c;
    const set = setModuleFinish(c, itemId, requested, mapping);
    if (set.ok) return set.comp;
    const module = c.modules.find((m) => m.itemId === itemId)!;
    fallbacks.push({ moduleKey: module.moduleKey, requested, used: effectiveFinish(c, module) });
    return c;
  };
  comp = withRequested(comp, headId, head.finishKey);
  let tail = headId;
  for (const next of kept.slice(1)) {
    const parent = defs.get(comp.modules.find((m) => m.itemId === tail)!.moduleKey)!;
    const verdict = attachCandidates(parent, usedConnectors(comp, tail), defs.get(next.moduleKey)!);
    if (verdict === 'ambiguous') return { ok: false, reason: 'ambiguous' };
    const appended = appendModule(comp, rev, tail, next.moduleKey, mapping, ids);
    if (!appended.ok) return { ok: false, reason: appended.reason === 'no-join' ? 'no-attach' : appended.reason };
    tail = appended.comp.modules[appended.comp.modules.length - 1]!.itemId;
    comp = withRequested(appended.comp, tail, next.finishKey);
  }
  return { ok: true, comp: normaliseComposition(comp), dropped, fallbacks };
}

const usedConnectors = (comp: ShapeOf, itemId: string): Set<string> =>
  new Set(
    comp.modules.flatMap((m) => [
      ...(m.itemId === itemId && m.attach ? [m.attach.connector] : []),
      ...(m.attach?.toItemId === itemId ? [m.attach.toConnector] : []),
    ]),
  );

/**
 * MOD-00 §4.2: appends `moduleKey` at the free connector of the end member `atItemId` (the new module becomes its
 * child). Refused for an unknown member or module (`unknown-module`), above `maxModules`, without a legal join
 * (`no-join`) or when no finish maps the module (`unmapped-module`).
 */
export function appendModule<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  atItemId: string,
  moduleKey: string,
  mapping: ModularMapping,
  ids: () => string,
): ModularEdit<T> {
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  const at = comp.modules.find((m) => m.itemId === atItemId);
  const parent = at && defs.get(at.moduleKey);
  const def = defs.get(moduleKey);
  if (!parent || !def) return { ok: false, reason: 'unknown-module' };
  if (comp.modules.length + 1 > rev.rules.maxModules) return { ok: false, reason: 'max-modules' };
  const join = joinOnto(parent, usedConnectors(comp, atItemId), def);
  if (!join) return { ok: false, reason: 'no-join' };
  const finish = finishFor(rev, moduleKey, comp.finishKey, mapping);
  if (!finish) return { ok: false, reason: 'unmapped-module' };
  const module: CompositionModule = {
    itemId: ids(), moduleKey, ...finish, attach: { toItemId: atItemId, toConnector: join.parent, connector: join.child },
  };
  return { ok: true, comp: normaliseComposition({ ...comp, modules: [...comp.modules, module] }) };
}

interface Edge {
  a: string;
  aConnector: string;
  b: string;
  bConnector: string;
}

/** Re-directs `edges` away from `head` (each module's `attach` names its neighbour towards the head). */
function orient(modules: readonly CompositionModule[], edges: readonly Edge[], head: string): CompositionModule[] {
  const attach = new Map<string, CompositionModule['attach']>();
  const seen = new Set([head]);
  const queue = [head];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of edges) {
      const [from, fromC, to, toC] = e.a === id ? [e.a, e.aConnector, e.b, e.bConnector] : [e.b, e.bConnector, e.a, e.aConnector];
      if (from !== id || seen.has(to)) continue;
      seen.add(to);
      attach.set(to, { toItemId: from, toConnector: fromC, connector: toC });
      queue.push(to);
    }
  }
  return modules.map((m) => {
    const { attach: _old, ...rest } = m;
    const next = attach.get(m.itemId);
    return next ? { ...rest, attach: next } : rest;
  });
}

/** MOD-7 7b: joined members first, free members after them (stable), so `modules[0]` is never a free member. */
const joinedFirst = (modules: readonly CompositionModule[]): CompositionModule[] => [
  ...modules.filter((m) => !isFreeMember(m)),
  ...modules.filter(isFreeMember),
];

/**
 * MOD-7 7b: the free members' poses re-expressed in the frame of a new anchor transform `anchor`, keeping each free member
 * where `transforms` (a layout of the same group) puts it.
 */
const rebasedPoses = (
  modules: readonly CompositionModule[],
  transforms: ReadonlyMap<string, ModuleTransform>,
  anchor: ModuleTransform,
): CompositionModule[] | null => {
  // A re-base must keep the ottoman where it stands: refuse (null) rather than clamp a pose out of bounds.
  const out: CompositionModule[] = [];
  for (const m of modules) {
    if (!m.pose) {
      out.push(m);
      continue;
    }
    const pose = exactPose(relativePose(anchor, transforms.get(m.itemId)!));
    if (!pose) return null;
    out.push({ ...m, pose });
  }
  return out;
};

/** MOD-7 7b: `roundPose` without clamping: null when the pose lies outside ±`MODULAR_LIMITS.pose`. */
function exactPose(pose: CompositionPose): CompositionPose | null {
  if (Math.abs(pose.x) > MODULAR_LIMITS.pose || Math.abs(pose.z) > MODULAR_LIMITS.pose) return null;
  return roundPose(pose);
}

/**
 * MOD-00 §4.2: removes one member and re-chains: its two neighbours are joined directly when their freed connectors
 * mate (else `rechain`). When the anchor goes, a surviving neighbour becomes the anchor at its current transform, so
 * it does not move. Refused for the last module (`last-module`) or a composition that does not lay out (`layout`).
 * MOD-7 7b: a free member just leaves (nothing re-chains or moves); the last JOINED member cannot go (`last-module`) while
 * free members remain; when the anchor goes, the free members' poses are re-based on the new anchor so they stay put.
 */
export function removeModule<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  itemId: string,
): ModularEdit<T> {
  const target = comp.modules.find((m) => m.itemId === itemId);
  if (!target) return { ok: false, reason: 'unknown-module' };
  if (isFreeMember(target)) return { ok: true, comp: normaliseComposition({ ...comp, modules: comp.modules.filter((m) => m.itemId !== itemId) }) };
  if (comp.modules.filter((m) => !isFreeMember(m)).length === 1) return { ok: false, reason: 'last-module' };
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) return { ok: false, reason: 'layout' };
  // From here on the composition lays out: every module key, connector key and transform below exists, so the
  // non-null assertions hold.
  const edges: Edge[] = comp.modules.flatMap((m) =>
    m.attach ? [{ a: m.itemId, aConnector: m.attach.connector, b: m.attach.toItemId, bConnector: m.attach.toConnector }] : [],
  );
  const touching = edges.filter((e) => e.a === itemId || e.b === itemId);
  const kept = edges.filter((e) => e.a !== itemId && e.b !== itemId);
  const neighbours = touching.map((e) => (e.a === itemId ? { id: e.b, connector: e.bConnector } : { id: e.a, connector: e.aConnector }));
  if (neighbours.length === 2) {
    const defs = new Map(rev.modules.map((m) => [m.key, m]));
    const connectorOf = (id: string, key: string) =>
      defs.get(comp.modules.find((m) => m.itemId === id)!.moduleKey)!.connectors.find((c) => c.key === key)!;
    const [x, y] = neighbours as [(typeof neighbours)[0], (typeof neighbours)[0]];
    if (!connectorsMate(connectorOf(x.id, x.connector), connectorOf(y.id, y.connector))) return { ok: false, reason: 'rechain' };
    kept.push({ a: x.id, aConnector: x.connector, b: y.id, bConnector: y.connector });
  }
  const survivors = comp.modules.filter((m) => m.itemId !== itemId);
  const oldHead = comp.modules.find((m) => !m.attach && !isFreeMember(m))!.itemId;
  const head = oldHead !== itemId ? oldHead : neighbours[0]!.id;
  const modules = joinedFirst(orient(survivors, kept, head));
  if (comp.anchorItemId !== itemId) return { ok: true, comp: normaliseComposition({ ...comp, modules }) };
  const anchor = neighbours[0]!.id;
  const t = layout.transforms.get(anchor)!;
  const rebased = rebasedPoses(modules, layout.transforms, t);
  if (!rebased) return { ok: false, reason: 'pose' };
  return {
    ok: true,
    comp: normaliseComposition({
      ...comp, modules: rebased, anchorItemId: anchor, position: { x: t.x, z: t.z }, rotationY: t.rotationY,
    }),
  };
}

/**
 * MOD-7 7b: the same group with `anchorItemId` (a joined member) as its anchor, at that member's current transform, and the
 * free members' poses re-based on it, so nothing moves. Refused for an unknown or free member (`unknown-module`, `free`)
 * or a group that does not lay out (`layout`). The editor's reconfigure uses it when the kept anchor is not the draft's.
 */
export function reanchorComposition<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  anchorItemId: string,
): ModularEdit<T> {
  const member = comp.modules.find((m) => m.itemId === anchorItemId);
  if (!member) return { ok: false, reason: 'unknown-module' };
  if (isFreeMember(member)) return { ok: false, reason: 'free' };
  if (anchorItemId === comp.anchorItemId) return { ok: true, comp };
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) return { ok: false, reason: 'layout' };
  const t = layout.transforms.get(anchorItemId)!;
  const rebased = rebasedPoses(comp.modules, layout.transforms, t);
  if (!rebased) return { ok: false, reason: 'pose' };
  return { ok: true, comp: { ...comp, anchorItemId, position: { x: t.x, z: t.z }, rotationY: t.rotationY, modules: rebased } };
}

/** Gap between the front of the sofa and a free module's default pose, metres. */
export const FREE_MODULE_GAP = 0.25;

/**
 * MOD-7 7b: the default pose of a new free module `def`, in the anchor's frame: centred on the anchor's run (the chain-
 * contiguous members turned like the anchor), `FREE_MODULE_GAP` in front (+Z) of whatever joined member lies across its
 * width, unturned, rounded to 1 mm. Null when the joined members do not lay out.
 */
function defaultFreePose(comp: ShapeOf, rev: ModularSystemRevPayload, def: ModularModule): CompositionPose | null {
  const joined = { anchorItemId: comp.anchorItemId, modules: comp.modules.filter((m) => !isFreeMember(m)), position: { x: 0, z: 0 }, rotationY: 0 };
  const bounds = compositionBounds(joined, rev);
  if (!bounds) return null;
  const order = chainOrder(joined);
  const straight = (m: CompositionModule) => Math.abs(normaliseAngle(bounds.members.get(m.itemId)!.rotationY)) < 1e-6;
  const at = order.findIndex((m) => m.itemId === comp.anchorItemId);
  let lo = at;
  let hi = at;
  while (lo > 0 && straight(order[lo - 1]!)) lo--;
  while (hi < order.length - 1 && straight(order[hi + 1]!)) hi++;
  const runXs = order.slice(lo, hi + 1).flatMap((m) => bounds.members.get(m.itemId)!.corners.map(([x]) => x));
  const x = (Math.min(...runXs) + Math.max(...runXs)) / 2;
  const half = def.footprint.w / 2;
  let front = -Infinity;
  for (const box of bounds.members.values()) {
    const xs = box.corners.map(([cx]) => cx);
    if (Math.max(...xs) > x - half && Math.min(...xs) < x + half) front = Math.max(front, ...box.corners.map(([, cz]) => cz));
  }
  return roundPose({ x, z: front + FREE_MODULE_GAP + def.footprint.d / 2, rotationY: 0 });
}

/**
 * MOD-7 7b: adds the free module `moduleKey` (a `free: true` definition) at `pose` (anchor frame; rounded and bounded), or
 * by default centred in front of the anchor's run (`defaultFreePose`). Refused for an unknown module (`unknown-module`),
 * a joined one (`not-free`), a third free member (`max-free`), above `maxModules` (free members count), without a mapped
 * finish (`unmapped-module`) or when the group does not lay out (`layout`).
 */
export function addFreeModule<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  moduleKey: string,
  mapping: ModularMapping,
  ids: () => string,
  pose?: CompositionPose,
): ModularEdit<T> {
  const def = rev.modules.find((m) => m.key === moduleKey);
  if (!def) return { ok: false, reason: 'unknown-module' };
  if (def.free !== true) return { ok: false, reason: 'not-free' };
  if (comp.modules.filter(isFreeMember).length >= MODULAR_LIMITS.freeModules) return { ok: false, reason: 'max-free' };
  if (comp.modules.length + 1 > Math.min(rev.rules.maxModules, MODULAR_LIMITS.maxModules)) return { ok: false, reason: 'max-modules' };
  const finish = finishFor(rev, moduleKey, comp.finishKey, mapping);
  if (!finish) return { ok: false, reason: 'unmapped-module' };
  if (pose && ![pose.x, pose.z, pose.rotationY].every(Number.isFinite)) return { ok: false, reason: 'pose' };
  const at = pose ? roundPose(pose) : defaultFreePose(comp, rev, def);
  if (!at) return { ok: false, reason: 'layout' };
  const module: CompositionModule = { itemId: ids(), moduleKey, ...finish, pose: at };
  return { ok: true, comp: normaliseComposition({ ...comp, modules: [...comp.modules, module] }) };
}

/**
 * MOD-7 7b: moves the free member `itemId` to `pose` (anchor frame), rounded to 1 mm and bounded to ±`MODULAR_LIMITS.pose`.
 * A transform change, not a structural one. Refused for an unknown member, a joined one (`not-free`) or a non-finite pose.
 */
export function moveFreeModule<T extends Composition | CompositionDraft>(comp: T, itemId: string, pose: CompositionPose): ModularEdit<T> {
  const member = comp.modules.find((m) => m.itemId === itemId);
  if (!member) return { ok: false, reason: 'unknown-module' };
  if (!isFreeMember(member)) return { ok: false, reason: 'not-free' };
  if (![pose.x, pose.z, pose.rotationY].every(Number.isFinite)) return { ok: false, reason: 'pose' };
  const next = roundPose(pose);
  return { ok: true, comp: { ...comp, modules: comp.modules.map((m) => (m.itemId === itemId ? { ...m, pose: next } : m)) } };
}

/**
 * MOD-7 7b-3: `moveFreeModule` with the member's centre given in WORLD x/z (the editor's drag): the point is expressed in
 * the anchor's frame (the group transform) and the member keeps its own turn. Same refusals as `moveFreeModule`.
 */
export function moveFreeModuleTo<T extends Composition | CompositionDraft>(comp: T, itemId: string, world: { x: number; z: number }): ModularEdit<T> {
  const member = comp.modules.find((m) => m.itemId === itemId);
  if (!member) return { ok: false, reason: 'unknown-module' };
  if (!member.pose) return { ok: false, reason: 'not-free' };
  const local = relativePose({ x: comp.position.x, z: comp.position.z, rotationY: comp.rotationY }, { x: world.x, z: world.z, rotationY: 0 });
  return moveFreeModule(comp, itemId, { x: local.x, z: local.z, rotationY: member.pose.rotationY });
}

/** MOD-7 7b: how far a free member may stand from the sofa (its footprint from the joined members' rectangle), metres. */
export const FREE_MAX_DISTANCE = 2;

/**
 * MOD-7 7b: the distance between the footprint of the member `itemId` and the axis-aligned rectangle of the joined members
 * (configurator and editor); Infinity when the group does not lay out or `itemId` is not a member.
 */
export function freeDistance(
  comp: Pick<Composition, 'anchorItemId' | 'modules' | 'position' | 'rotationY'>,
  rev: ModularSystemRevPayload,
  itemId: string,
): number {
  const bounds = compositionBounds(comp, rev);
  const box = bounds?.members.get(itemId);
  if (!bounds || !box) return Infinity;
  const joined = comp.modules.filter((m) => !isFreeMember(m)).flatMap((m) => bounds.members.get(m.itemId)!.corners);
  const xs = joined.map(([x]) => x);
  const zs = joined.map(([, z]) => z);
  const bx = box.corners.map(([x]) => x);
  const bz = box.corners.map(([, z]) => z);
  const dx = Math.max(0, Math.min(...xs) - Math.max(...bx), Math.min(...bx) - Math.max(...xs));
  const dz = Math.max(0, Math.min(...zs) - Math.max(...bz), Math.min(...bz) - Math.max(...zs));
  return Math.hypot(dx, dz);
}

/**
 * The modules in path order. A head with one child comes first; a head with two children sits between its children's
 * branches (the first-listed child's branch first, reversed). A shape that is not a path keeps the stored order.
 * MOD-7 7b: free (posed) members are not on the path and are left out.
 */
export function chainOrder(comp: ShapeOf): CompositionModule[] {
  if (chainShape(comp).reasons.length) return [...comp.modules];
  const byId = new Map(comp.modules.map((m) => [m.itemId, m]));
  const children = (id: string) => comp.modules.filter((m) => m.attach?.toItemId === id);
  const walk = (start: CompositionModule): CompositionModule[] => {
    const out = [start];
    for (let next = children(start.itemId)[0]; next; next = children(next.itemId)[0]) out.push(next);
    return out;
  };
  const head = comp.modules.find((m) => !m.attach && !isFreeMember(m))!;
  const [first, second] = children(head.itemId);
  if (!first) return [head];
  if (!second) return [head, ...walk(first)];
  return [...walk(first).reverse(), byId.get(head.itemId)!, ...walk(second)];
}

/**
 * The composition as `{moduleKey, finishKey?}` LEFT TO RIGHT (the codec and `compositionFromChain` convention): the
 * path order of `chainOrder`, reversed when its first module joins the next one at a LEFT connector. The head of the
 * rebuilt composition is the first entry, so it may differ from this composition's head. `null` when the composition
 * is not a path (`compositionShapeReasons` is non-empty) or its revision lacks a module.
 */
export function compositionToChain(
  comp: ShapeOf,
  rev: ModularSystemRevPayload,
): { moduleKey: string; finishKey?: string }[] | null {
  const order = leftToRight(comp, rev);
  return order && order.map((m) => ({ moduleKey: m.moduleKey, ...(m.finishKey !== undefined ? { finishKey: m.finishKey } : {}) }));
}

/** The joined members in `compositionToChain` order, or null (see there). */
function leftToRight(comp: ShapeOf, rev: ModularSystemRevPayload): CompositionModule[] | null {
  if (chainShape(comp).reasons.length) return null;
  const defs = new Map(rev.modules.map((m) => [m.key, m]));
  let order = chainOrder(comp);
  if (order.some((m) => !defs.has(m.moduleKey))) return null;
  if (order.length > 1) {
    const [first, second] = [order[0]!, order[1]!];
    const key = second.attach?.toItemId === first.itemId ? second.attach.toConnector : first.attach?.connector;
    const side = defs.get(first.moduleKey)!.connectors.find((c) => c.key === key)?.side;
    if (side === 'LEFT') order = [...order].reverse();
  }
  return order;
}

/** MOD-7 7b: a free member as `compositionFreeModules` lists it: its pose is in the frame of the chain's first module. */
export interface FreeModuleEntry {
  moduleKey: string;
  finishKey?: string;
  pose: CompositionPose;
}

/**
 * MOD-7 7b: the companion of `compositionToChain` for the free members (which it leaves out): each with its pose re-based
 * on the FIRST entry of `compositionToChain` (the head and anchor of a `compositionFromChain` rebuild), so a rebuild plus
 * `withFreeModules` keeps every free member where it stood relative to the sofa. `[]` without free members; null when
 * `compositionToChain` is null or the group does not lay out.
 */
export function compositionFreeModules(comp: ShapeOf, rev: ModularSystemRevPayload): FreeModuleEntry[] | null {
  const order = leftToRight(comp, rev);
  if (!order) return null;
  const free = comp.modules.filter(isFreeMember);
  if (!free.length) return [];
  const layout = layoutComposition({ ...comp, position: { x: 0, z: 0 }, rotationY: 0 }, rev);
  if (!layout.ok) return null;
  const head = layout.transforms.get(order[0]!.itemId)!;
  const entries: FreeModuleEntry[] = [];
  for (const m of free) {
    const pose = exactPose(relativePose(head, layout.transforms.get(m.itemId)!));
    if (!pose) return null; // out of bounds: never move an ottoman silently
    entries.push({ moduleKey: m.moduleKey, ...(m.finishKey !== undefined ? { finishKey: m.finishKey } : {}), pose });
  }
  return entries;
}

/**
 * MOD-7 7b: `compositionFreeModules` entries added back to a rebuilt draft (`compositionFromChain`), each pose taken in the
 * frame of the draft's first `compositionToChain` module and re-based on its anchor. An entry whose module is unknown or no
 * longer free in `rev`, or that `addFreeModule` refuses (`max-free`, `max-modules`, `unmapped-module`), is listed in
 * `dropped`; a requested finish that is not mapped falls back like `compositionFromChain` (`fallbacks`). Null when the draft
 * does not lay out.
 */
export function withFreeModules<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  free: readonly FreeModuleEntry[],
  mapping: ModularMapping,
  ids: () => string,
): { comp: T; dropped: string[]; fallbacks: ChainFinishFallback[] } | null {
  if (!free.length) return { comp, dropped: [], fallbacks: [] };
  const order = leftToRight(comp, rev);
  const layout = layoutComposition(comp, rev);
  if (!order || !layout.ok) return null;
  const head = layout.transforms.get(order[0]!.itemId)!;
  const anchor = layout.transforms.get(comp.anchorItemId)!;
  const dropped: string[] = [];
  const fallbacks: ChainFinishFallback[] = [];
  let next = comp;
  for (const entry of free) {
    const pose = relativePose(anchor, composePose(head, entry.pose));
    const added = addFreeModule(next, rev, entry.moduleKey, mapping, ids, pose);
    if (!added.ok) {
      dropped.push(entry.moduleKey);
      continue;
    }
    next = added.comp;
    const itemId = next.modules[next.modules.length - 1]!.itemId;
    if (entry.finishKey === undefined || !rev.finishes.some((f) => f.key === entry.finishKey)) continue;
    const set = setModuleFinish(next, itemId, entry.finishKey, mapping);
    if (set.ok) next = set.comp;
    else fallbacks.push({ moduleKey: entry.moduleKey, requested: entry.finishKey, used: effectiveFinish(next, next.modules[next.modules.length - 1]!) });
  }
  return { comp: next, dropped, fallbacks };
}

/**
 * Overall width (x extent) by depth (z extent) of the laid-out group at rotation 0, free members excluded. `legs` is the length of each arm
 * of an L: a leg is a maximal run of chain-contiguous members (path order) with equal rotation, measured along the
 * run's own width axis; the corner module sits in the first run. `legs` is `[]` unless there are exactly two runs
 * (straight, S/U and other shapes have none). All zero when the group does not lay out.
 */
export function compositionDimensions(
  comp: Pick<Composition, 'anchorItemId' | 'modules' | 'position' | 'rotationY'>,
  rev: ModularSystemRevPayload,
): { width: number; depth: number; legs: number[] } {
  // MOD-7 7b: the sofa's size: free members (ottomans) are left out (`compositionBounds` includes them).
  const joined = { ...comp, modules: comp.modules.filter((m) => !isFreeMember(m)) };
  const bounds = compositionBounds({ ...joined, position: { x: 0, z: 0 }, rotationY: 0 }, rev);
  if (!bounds) return { width: 0, depth: 0, legs: [] };
  const runs: { rotationY: number; corners: [number, number][] }[] = [];
  for (const m of chainOrder(joined)) {
    const box = bounds.members.get(m.itemId)!;
    const rotation = normaliseAngle(box.rotationY);
    let run = runs[runs.length - 1];
    if (!run || Math.abs(normaliseAngle(run.rotationY - rotation)) >= 1e-6) runs.push((run = { rotationY: rotation, corners: [] }));
    run.corners.push(...(box.corners as [number, number][]));
  }
  return {
    width: bounds.rect.maxX - bounds.rect.minX,
    depth: bounds.rect.maxZ - bounds.rect.minZ,
    legs:
      runs.length !== 2
        ? []
        : runs.map((l) => {
            const along = l.corners.map(([x, z]) => x * Math.cos(l.rotationY) - z * Math.sin(l.rotationY));
            return Math.max(...along) - Math.min(...along);
          }),
  };
}

/**
 * MOD-00 §4.2: reconfiguring `old` into `next` (e.g. a fresh `presetToComposition`). Every module that survives —
 * the same module key at the same chain position — keeps its `itemId` and its effective finish; the other modules of
 * `next` keep the ids minted for them. The result keeps `old.id`. MOD-7 7b: a free member of `next` survives as the first
 * unmatched free member of `old` with the same module key (its id and effective finish; the pose is `next`'s). The anchor
 * and poses are `next`'s: a caller that keeps another anchor re-bases with `reanchorComposition`.
 */
export function diffForReconfigure<T extends Composition | CompositionDraft>(
  old: Pick<Composition, 'id' | 'finishKey' | 'anchorItemId' | 'modules'>,
  next: T,
): { comp: T; kept: string[]; added: string[]; removed: string[] } {
  const before = chainOrder(old);
  const after = chainOrder(next);
  const rename = new Map<string, string>();
  const finishes = new Map<string, string>();
  after.forEach((m, i) => {
    const o = before[i];
    if (o && o.moduleKey === m.moduleKey) {
      rename.set(m.itemId, o.itemId);
      finishes.set(m.itemId, effectiveFinish(old, o));
    }
  });
  // MOD-7 7b: free members survive by module key, in listed order; `next`'s poses (already in its anchor's frame) are kept.
  const oldFree = old.modules.filter(isFreeMember);
  const taken = new Set<string>();
  for (const m of next.modules.filter(isFreeMember)) {
    const o = oldFree.find((x) => !taken.has(x.itemId) && x.moduleKey === m.moduleKey);
    if (!o) continue;
    taken.add(o.itemId);
    rename.set(m.itemId, o.itemId);
    finishes.set(m.itemId, effectiveFinish(old, o));
  }
  const id = (itemId: string) => rename.get(itemId) ?? itemId;
  const modules = next.modules.map((m) => {
    const finish = finishes.get(m.itemId);
    const renamed: CompositionModule = { ...m, itemId: id(m.itemId), ...(finish !== undefined ? { finishKey: finish } : {}) };
    return m.attach ? { ...renamed, attach: { ...m.attach, toItemId: id(m.attach.toItemId) } } : renamed;
  });
  const comp = normaliseComposition({ ...next, id: old.id, anchorItemId: id(next.anchorItemId), modules });
  const keptIds = new Set(rename.values());
  return {
    comp,
    kept: [...keptIds],
    added: modules.map((m) => m.itemId).filter((itemId) => !keptIds.has(itemId)),
    removed: old.modules.map((m) => m.itemId).filter((itemId) => !keptIds.has(itemId)),
  };
}

// ───────────────────────────── validation ─────────────────────────────

type Scene = Pick<SceneDocument, 'items' | 'compositions'>;
type Item = PlacedItem;

/** How a raw issue's severity is chosen (§3.2). */
type Kind = 'structural' | 'catalogue' | 'layout' | 'open-end' | 'warning';

interface RawIssue {
  issue: Omit<PlacementIssue, 'severity'>;
  compositionId: string;
  kind: Kind;
}

const MESSAGES = {
  COMPOSITION_UNKNOWN: 'This item belongs to a modular group that does not exist.',
  COMPOSITION_DUPLICATE_ID: 'Two modular groups have the same id.',
  COMPOSITION_MEMBER_MISMATCH: 'The modules of this group do not match its items.',
  COMPOSITION_MEMBER_INVALID: 'A module of a modular group must be a plain floor item.',
  COMPOSITION_INVALID: 'This modular group cannot be put together this way.',
  COMPOSITION_SYSTEM_UNKNOWN: 'This modular group refers to a system that does not exist.',
  COMPOSITION_SYSTEM_UNAVAILABLE: 'This modular system is not available any more.',
  COMPOSITION_REVISION_STALE: 'This modular system was updated; configure the group again.',
  COMPOSITION_REVISION_RETIRED: 'This modular group was made with an older version of its system.',
  COMPOSITION_FINISH_MISMATCH: 'A module does not match the finish chosen for it.',
  COMPOSITION_MEMBER_MISSING: 'A module of this group is not available any more.',
  COMPOSITION_LAYOUT_MISMATCH: 'The modules of this group are not joined where they should be.',
  COMPOSITION_SELF_OVERLAP: 'Modules of this group overlap.',
  COMPOSITION_OPEN_END: 'This modular group has an open end.',
  COMPOSITION_UNEVEN_FLOOR: 'This modular group stands across a floor step.',
} as const;
type CompositionCode = keyof typeof MESSAGES;

const issueOf = (
  code: CompositionCode,
  compositionId: string,
  itemIds: readonly string[],
  details: Record<string, string | number> = {},
): Omit<PlacementIssue, 'severity'> => ({
  code, itemIds: [...new Set(itemIds)], message: MESSAGES[code], details: { compositionId, ...details },
});

/** JSON with sorted keys. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

const itemsById = (scene: Pick<SceneDocument, 'items'>): Map<string, Item[]> => {
  const map = new Map<string, Item[]>();
  for (const item of scene.items) map.set(item.id, [...(map.get(item.id) ?? []), item]);
  return map;
};

interface StructuralState {
  raw: RawIssue[];
  /** Shape reasons per composition (`anchor`, `chain`), merged into `COMPOSITION_INVALID`. */
  shape: Map<Composition, string[]>;
  /** Compositions without any catalogue-free issue, each with its member items. */
  valid: Map<Composition, Item[]>;
}

function structuralState(scene: Scene): StructuralState {
  const comps = scene.compositions ?? [];
  const byId = itemsById(scene);
  const raw: RawIssue[] = [];
  const broken = new Set<Composition>();
  const push = (comp: Composition | null, compositionId: string, issue: Omit<PlacementIssue, 'severity'>) => {
    raw.push({ issue, compositionId, kind: 'structural' });
    if (comp) broken.add(comp);
  };

  const compIds = new Map<string, Composition[]>();
  for (const comp of comps) compIds.set(comp.id, [...(compIds.get(comp.id) ?? []), comp]);
  for (const [id, group] of compIds)
    if (group.length > 1) {
      for (const comp of group) broken.add(comp);
      push(null, id, issueOf('COMPOSITION_DUPLICATE_ID', id, group.flatMap((c) => c.modules.map((m) => m.itemId)), { count: group.length }));
    }

  const listings = new Map<string, number>();
  for (const comp of comps) for (const m of comp.modules) listings.set(m.itemId, (listings.get(m.itemId) ?? 0) + 1);

  const shape = new Map<Composition, string[]>();
  const members = new Map<Composition, Item[]>();
  for (const comp of comps) {
    const listed = new Set(comp.modules.map((m) => m.itemId));
    const mismatched: string[] = [];
    const found: Item[] = [];
    for (const m of comp.modules) {
      const items = byId.get(m.itemId) ?? [];
      if (items.length !== 1 || listings.get(m.itemId)! > 1 || items[0]!.compositionId !== comp.id) mismatched.push(m.itemId);
      if (items.length === 1) found.push(items[0]!);
    }
    for (const item of scene.items) if (item.compositionId === comp.id && !listed.has(item.id)) mismatched.push(item.id);
    if (mismatched.length) push(comp, comp.id, issueOf('COMPOSITION_MEMBER_MISMATCH', comp.id, mismatched));
    const invalid = found.filter((item) => isCustomFurnitureItem(item) || item.parentItemId !== undefined || item.anchor !== 'FLOOR');
    if (invalid.length) push(comp, comp.id, issueOf('COMPOSITION_MEMBER_INVALID', comp.id, invalid.map((i) => i.id)));
    const reasons = chainShape(comp).reasons;
    shape.set(comp, reasons);
    if (reasons.length) broken.add(comp);
    members.set(comp, found);
  }

  for (const item of scene.items)
    if (item.compositionId !== undefined && !compIds.has(item.compositionId))
      push(null, item.compositionId, issueOf('COMPOSITION_UNKNOWN', item.compositionId, [item.id]));

  const valid = new Map<Composition, Item[]>();
  for (const comp of comps) if (!broken.has(comp)) valid.set(comp, members.get(comp)!);
  return { raw, shape, valid };
}

const invalidIssue = (comp: Composition, reasons: readonly string[]): RawIssue => ({
  issue: issueOf('COMPOSITION_INVALID', comp.id, comp.modules.map((m) => m.itemId), { reasons: ordered(reasons).join(',') }),
  compositionId: comp.id,
  kind: 'structural',
});

const structuralRaw = (state: StructuralState): RawIssue[] => [
  ...state.raw,
  ...[...state.shape].flatMap(([comp, reasons]) => (reasons.length ? [invalidIssue(comp, reasons)] : [])),
];

/**
 * §3.2, catalogue-free (BLOCK): `COMPOSITION_DUPLICATE_ID`, `COMPOSITION_UNKNOWN`, `COMPOSITION_MEMBER_MISMATCH`,
 * `COMPOSITION_MEMBER_INVALID` and the shape part of `COMPOSITION_INVALID` (reasons `anchor`, `chain`). Every issue
 * carries `details.compositionId`.
 */
export function structuralCompositionIssues(scene: Scene): PlacementIssue[] {
  return structuralRaw(structuralState(scene)).map(({ issue }) => ({ ...issue, severity: 'BLOCK' }));
}

/**
 * §4.1: the compositions without a catalogue-free issue count as one placement each, and their members (the items
 * listed in `modules` whose `compositionId` is the record's id) are free.
 * Security (MOD-1a review): members are free on structural validity alone (no catalogue), so every write path must refuse
 * the catalogue BLOCKs (the API's `assertCompositions`) before it checks the quota; otherwise a fake system saves quota-free.
 */
export function compositionPlacements(scene: Scene): { groups: number; free: ReadonlySet<Item> } {
  const { valid } = structuralState(scene);
  return { groups: valid.size, free: new Set([...valid.values()].flat()) };
}

/** The facts beyond the scene and catalogue some codes need; without them those codes are not checked. */
export interface CompositionContext {
  /**
   * The product ids the reader may see (the server passes them); a member whose product is not in it is
   * `COMPOSITION_MEMBER_MISSING`. Absent = that code is not evaluated.
   */
  visibleProductIds?: ReadonlySet<string>;
  /** For `COMPOSITION_UNEVEN_FLOOR`. */
  room?: Pick<RoomDocument, 'raisedAreas'>;
}

/** Item-transform tolerances of `COMPOSITION_LAYOUT_MISMATCH`. */
export const COMPOSITION_LAYOUT_TOLERANCE = { distance: 0.001, angle: 0.001 } as const;

function catalogueRaw(
  scene: Scene,
  catalog: ModularCatalog,
  state: StructuralState,
  context: CompositionContext,
): { raw: RawIssue[]; clean: Set<string>; openEnd: Map<string, ModularSystemRevPayload['rules']['openEnd']> } {
  const raw: RawIssue[] = [];
  const clean = new Set<string>();
  const openEnd = new Map<string, ModularSystemRevPayload['rules']['openEnd']>();
  const byId = itemsById(scene);
  const firstItem = (id: string) => byId.get(id)?.[0];
  for (const comp of scene.compositions ?? []) {
    const memberIds = comp.modules.map((m) => m.itemId);
    const push = (kind: Kind, code: CompositionCode, itemIds: readonly string[], details?: Record<string, string | number>) =>
      raw.push({ issue: issueOf(code, comp.id, itemIds, details), compositionId: comp.id, kind });
    const shape = state.shape.get(comp) ?? [];
    const entry = catalog.get(comp.systemId);
    if (!entry) {
      // Review M1: no layout can be checked, so the code is transform-aware like the layout codes (a moved member or
      // group of an unchanged composition is BLOCK).
      push('layout', 'COMPOSITION_SYSTEM_UNKNOWN', memberIds);
      if (shape.length) raw.push(invalidIssue(comp, shape));
      continue;
    }
    if (entry.status !== 'ACTIVE') push('catalogue', 'COMPOSITION_SYSTEM_UNAVAILABLE', memberIds, { status: entry.status });
    // MOD-1b review LOW-1: a system that is not ACTIVE names no current revision (the reader may only see what it
    // already pins), so the detail is left out.
    if (comp.systemRev !== entry.currentRev)
      push('catalogue', 'COMPOSITION_REVISION_STALE', memberIds, entry.status === 'ACTIVE' ? { currentRev: entry.currentRev } : {});
    const rev = entry.revisions.get(comp.systemRev);
    if (!rev) {
      push('layout', 'COMPOSITION_SYSTEM_UNKNOWN', memberIds, { reason: 'revision' });
      if (shape.length) raw.push(invalidIssue(comp, shape));
      continue;
    }
    openEnd.set(comp.id, rev.rules.openEnd);

    const finishes = new Set(rev.finishes.map((f) => f.key));
    const layout = layoutComposition(comp, rev);
    const reasons = new Set([...shape, ...(layout.ok ? [] : layout.reasons)]);
    if (!finishes.has(comp.finishKey) || comp.modules.some((m) => m.finishKey !== undefined && !finishes.has(m.finishKey)))
      reasons.add('finish');
    if (reasons.size) raw.push(invalidIssue(comp, [...reasons]));

    const defs = new Set(rev.modules.map((m) => m.key));
    const missing: string[] = [];
    const mismatch: string[] = [];
    for (const m of comp.modules) {
      const item = firstItem(m.itemId);
      if (!item || !defs.has(m.moduleKey)) continue;
      if (context.visibleProductIds && !context.visibleProductIds.has(item.productId)) {
        missing.push(item.id);
        continue;
      }
      const target = entry.mapping.get(modularMappingKey(m.moduleKey, effectiveFinish(comp, m)));
      if (!target || target.productId !== item.productId || target.variantId !== (item.variantId ?? null)) mismatch.push(item.id);
    }
    if (missing.length) push('catalogue', 'COMPOSITION_MEMBER_MISSING', missing);
    if (mismatch.length) push('catalogue', 'COMPOSITION_FINISH_MISMATCH', mismatch);

    if (!layout.ok) continue;
    const moved: string[] = [];
    for (const m of comp.modules) {
      const item = firstItem(m.itemId);
      const t = layout.transforms.get(m.itemId)!;
      if (
        item &&
        (Math.hypot(item.position.x - t.x, item.position.z - t.z) > COMPOSITION_LAYOUT_TOLERANCE.distance ||
          Math.abs(normaliseAngle(item.rotationY - t.rotationY)) > COMPOSITION_LAYOUT_TOLERANCE.angle)
      )
        moved.push(item.id);
    }
    if (moved.length) push('layout', 'COMPOSITION_LAYOUT_MISMATCH', moved);
    else if (state.valid.has(comp)) clean.add(comp.id);

    const bounds = compositionBounds(comp, rev)!;
    const overlaps = selfOverlaps(bounds);
    if (overlaps.length) push('layout', 'COMPOSITION_SELF_OVERLAP', overlaps.flat(), { count: overlaps.length });

    const defsByKey = new Map(rev.modules.map((d) => [d.key, d]));
    const open: string[] = [];
    let openCount = 0;
    for (const m of comp.modules) {
      const def = defsByKey.get(m.moduleKey)!;
      // MOD-7 7c: a console at the end of a run is a deliberate side table, not an unfinished end.
      if (def.moduleType === 'CONSOLE' || isFreeMember(m)) continue;
      const used = usedConnectors(comp, m.itemId);
      const free = def.connectors.filter((c) => !used.has(c.key)).length;
      if (!free) continue;
      open.push(m.itemId);
      openCount += free;
    }
    // MOD-7 7a-1: an armless series (rules.openEnd ALLOW) has open ends by design: no issue.
    if (openCount && rev.rules.openEnd !== 'ALLOW') push('open-end', 'COMPOSITION_OPEN_END', open, { count: openCount });

    const room = context.room;
    if (room?.raisedAreas.length) {
      const boxes = [...bounds.members.values()];
      const levels = new Set(boxes.map((b) => floorElevationAt(room, b.cx, b.cz)));
      if (levels.size > 1 || boxes.some((b) => footprintTouchesBothLevels(room, b)))
        push('warning', 'COMPOSITION_UNEVEN_FLOOR', memberIds);
    }
  }
  return { raw, clean, openEnd };
}

/** The stored scene's composition facts `compositionIssues` downgrades against. */
export interface ModularBaseline {
  /** `${code}|${compositionId}` of every stored issue, with its new-severity code. */
  issues: ReadonlySet<string>;
  /** Structural identity (`compositionIdentityOf`) by composition id. */
  identities: ReadonlyMap<string, string>;
  /** Group and member transforms by composition id; a difference makes the layout codes new. */
  transforms: ReadonlyMap<string, string>;
  /** The catalogue the baseline was built with; `validateScene` uses it unless given one. */
  catalog?: ModularCatalog;
}

const baselineKey = (code: string, compositionId: string) => `${code}|${compositionId}`;

function identityWith(comp: Composition, byId: ReadonlyMap<string, Item[]>): string {
  const n = normaliseComposition(comp);
  return stable({
    id: n.id,
    systemId: n.systemId,
    systemRev: n.systemRev,
    finishKey: n.finishKey,
    anchorItemId: n.anchorItemId,
    modules: n.modules.map((m) => ({
      itemId: m.itemId, moduleKey: m.moduleKey, effectiveFinish: effectiveFinish(n, m), attach: m.attach ?? null,
      // MOD-7 7b: being free is identity; the pose values are a transform (`transformsWith`).
      ...(m.pose ? { free: true } : {}),
    })),
    members: n.modules.map((m) => {
      const item = byId.get(m.itemId)?.[0];
      return item
        ? { id: item.id, productId: item.productId, variantId: item.variantId ?? null, compositionId: item.compositionId ?? null }
        : null;
    }),
  });
}

/**
 * §3.2: a composition's structural identity, after `normaliseComposition` (a redundant override is not a change):
 * its id, system, revision, finish, anchor and modules (effective finish, join), plus each member's id, product,
 * variant and `compositionId`. Transforms are not identity.
 */
export const compositionIdentityOf = (comp: Composition, scene: Pick<SceneDocument, 'items'>): string =>
  identityWith(comp, itemsById(scene));

/**
 * The group and member transforms (and MOD-7 7b free members' poses) as exact floats. Exact comparison is safe: the API stores the scene it validated, so
 * an untouched composition round-trips through JSON bit for bit; any edit, however small, is a transform change.
 */
function transformsWith(comp: Composition, byId: ReadonlyMap<string, Item[]>): string {
  return JSON.stringify([
    comp.position.x, comp.position.z, comp.rotationY,
    comp.modules.map((m) => {
      const item = byId.get(m.itemId)?.[0];
      const pose = m.pose ? [m.pose.x, m.pose.z, m.pose.rotationY] : [];
      return item ? [m.itemId, item.position.x, item.position.z, item.rotationY, ...pose] : [m.itemId, ...pose];
    }),
  ]);
}

function rawIssues(scene: Scene, catalog: ModularCatalog | null, context: CompositionContext) {
  const state = structuralState(scene);
  if (!catalog) return { state, raw: structuralRaw(state), clean: new Set<string>(), openEnd: new Map<string, ModularSystemRevPayload['rules']['openEnd']>() };
  const catalogue = catalogueRaw(scene, catalog, state, context);
  // The shape part of `COMPOSITION_INVALID` is merged into the catalogue one (one issue per composition).
  return { state, raw: [...state.raw, ...catalogue.raw], clean: catalogue.clean, openEnd: catalogue.openEnd };
}

/**
 * The stored scene's baseline, mirroring `customFurnitureBaselineOf`: with the catalogue of this load (`null` = the
 * catalogue rules are not run, structural callers only). `context` should match the one `validateScene` gets.
 */
export function modularBaselineOf(stored: Scene, catalog: ModularCatalog | null, context: CompositionContext = {}): ModularBaseline {
  const { raw } = rawIssues(stored, catalog, context);
  const byId = itemsById(stored);
  const identities = new Map<string, string>();
  const transforms = new Map<string, string>();
  for (const comp of stored.compositions ?? []) {
    if (identities.has(comp.id)) continue;
    identities.set(comp.id, identityWith(comp, byId));
    transforms.set(comp.id, transformsWith(comp, byId));
  }
  return {
    issues: new Set(raw.map((r) => baselineKey(r.issue.code, r.compositionId))),
    identities,
    transforms,
    ...(catalog ? { catalog } : {}),
  };
}

export interface CompositionReport {
  issues: PlacementIssue[];
  /** Compositions laid out on this validation without `COMPOSITION_LAYOUT_MISMATCH` and with no structural issue. */
  cleanLayouts: ReadonlySet<string>;
}

/**
 * §3.2: every `COMPOSITION_*` issue with its severity, and the compositions that laid out cleanly (`ITEM_OVERLAP`
 * between their members is skipped). Severities:
 * - structural codes and `COMPOSITION_INVALID`: BLOCK;
 * - an issue whose `(code, compositionId)` the baseline holds for a composition with the same identity is the
 *   "unchanged" WARNING (`REVISION_STALE` then reads `REVISION_RETIRED`); the layout codes also need the group and
 *   member transforms unchanged; otherwise BLOCK;
 * - `COMPOSITION_OPEN_END`: per `rules.openEnd` when new, WARNING when unchanged; `COMPOSITION_UNEVEN_FLOOR`: WARNING.
 */
export function compositionReport(
  scene: Scene,
  catalog: ModularCatalog,
  baseline?: ModularBaseline,
  context: CompositionContext = {},
): CompositionReport {
  const { raw, clean, openEnd } = rawIssues(scene, catalog, context);
  const byId = itemsById(scene);
  const unchanged = new Map<string, { identity: boolean; transforms: boolean }>();
  for (const comp of scene.compositions ?? []) {
    if (unchanged.has(comp.id)) continue;
    unchanged.set(comp.id, {
      identity: baseline?.identities.get(comp.id) === identityWith(comp, byId),
      transforms: baseline?.transforms.get(comp.id) === transformsWith(comp, byId),
    });
  }
  const issues = raw.map(({ issue, compositionId, kind }): PlacementIssue => {
    const same = unchanged.get(compositionId);
    const kept =
      same?.identity === true &&
      baseline?.issues.has(baselineKey(issue.code, compositionId)) === true &&
      (kind !== 'layout' || same.transforms);
    let severity: Severity;
    if (kind === 'structural') severity = 'BLOCK';
    else if (kind === 'warning' || kept) severity = 'WARNING';
    else if (kind === 'open-end') severity = openEnd.get(compositionId) === 'BLOCK' ? 'BLOCK' : 'WARNING';
    else severity = 'BLOCK';
    if (kept && issue.code === 'COMPOSITION_REVISION_STALE')
      return { ...issue, code: 'COMPOSITION_REVISION_RETIRED', message: MESSAGES.COMPOSITION_REVISION_RETIRED, severity };
    return { ...issue, severity };
  });
  return { issues, cleanLayouts: clean };
}

/** `compositionReport`'s issues. */
export const compositionIssues = (
  scene: Scene,
  catalog: ModularCatalog,
  baseline?: ModularBaseline,
  context?: CompositionContext,
): PlacementIssue[] => compositionReport(scene, catalog, baseline, context).issues;

/**
 * The flag rule (§5): ids of the compositions of `scene` that are new or whose structural identity differs from the
 * stored one, plus the `compositionId` of any item that newly names one. Transforms are ignored, so a moved group is
 * unchanged; removing a composition is not a change.
 */
export function changedCompositions(stored: Scene, scene: Scene): string[] {
  const storedById = itemsById(stored);
  const sceneById = itemsById(scene);
  const before = new Map<string, string[]>();
  for (const comp of stored.compositions ?? []) before.set(comp.id, [...(before.get(comp.id) ?? []), identityWith(comp, storedById)]);
  const changed = new Set<string>();
  for (const comp of scene.compositions ?? []) {
    const left = before.get(comp.id);
    const identity = identityWith(comp, sceneById);
    const at = left?.indexOf(identity) ?? -1;
    if (at < 0) changed.add(comp.id);
    else left!.splice(at, 1);
  }
  for (const item of scene.items) {
    if (item.compositionId === undefined) continue;
    if (!(storedById.get(item.id) ?? []).some((s) => s.compositionId === item.compositionId)) changed.add(item.compositionId);
  }
  return [...changed];
}

// ───────────────────────────── MOD-3b group operations ─────────────────────────────

type GroupRoom = Pick<RoomDocument, 'floorPolygon' | 'raisedAreas' | 'structures'>;

const centreOf = (rect: CompositionBounds['rect']): Vec2 => [(rect.minX + rect.maxX) / 2, (rect.minZ + rect.maxZ) / 2];

/** The axis-aligned footprint of a bounds rectangle. */
const rectFootprint = (rect: CompositionBounds['rect']): Footprint => {
  const [cx, cz] = centreOf(rect);
  return { cx, cz, width: rect.maxX - rect.minX, depth: rect.maxZ - rect.minZ, rotationY: 0 };
};

/** {@link compositionPlacementBounds}: the bounds group placement works on, and the clearance they carry (0 or `MODULAR_WALL_CLEARANCE`). */
export interface CompositionPlacementBounds extends CompositionBounds {
  pad: number;
}

/**
 * MOD-7 7a-5: the bounds group placement works on: the member boxes grown by `MODULAR_WALL_CLEARANCE` (see there) when their
 * rectangle fits the room somewhere (`clampFootprintToPolygon` finds an inside position), else the plain bounds (a group that
 * exactly fits a niche behaves as before; validation then reports any product overhang). Used by `clampComposition`,
 * `findCompositionSpot` and the web's `reclampGroups` "still fits" test, so they agree. Null when the group does not lay out.
 */
export function compositionPlacementBounds(
  comp: Pick<Composition, 'anchorItemId' | 'modules' | 'position' | 'rotationY'>,
  rev: ModularSystemRevPayload,
  floorPolygon: readonly Vec2[],
): CompositionPlacementBounds | null {
  const padded = compositionBounds(comp, rev, { pad: MODULAR_WALL_CLEARANCE });
  if (!padded) return null;
  const rect = rectFootprint(padded.rect);
  const at = clampFootprintToPolygon(rect, floorPolygon);
  if (footprintInsidePolygon(footprintCorners({ ...rect, cx: at.cx, cz: at.cz }), floorPolygon))
    return { ...padded, pad: MODULAR_WALL_CLEARANCE };
  return { ...compositionBounds(comp, rev)!, pad: 0 };
}

/** The group moved by `(dx, dz)` metres. The members follow through `layoutComposition` (the anchor carries the transform). */
export function moveComposition<T extends Composition | CompositionDraft>(
  comp: T,
  _rev: ModularSystemRevPayload,
  { dx, dz }: { dx: number; dz: number },
): T {
  return { ...comp, position: { x: comp.position.x + dx, z: comp.position.z + dz } };
}

/**
 * The group turned by `angle` radians (a delta, the same sign as `rotationY`) about the mean of its member footprint
 * centres. That point turns with the group (unlike the centre of the axis-aligned rectangle, which changes with the
 * angle), so turns are exactly invertible: +θ then −θ, or four quarter turns, return the start. The anchor transform is
 * recomputed so the pivot stays put. An unlaid-out group only gets the angle.
 */
export function rotateComposition<T extends Composition | CompositionDraft>(comp: T, rev: ModularSystemRevPayload, angle: number): T {
  const bounds = compositionBounds(comp, rev);
  const rotationY = normaliseAngle(comp.rotationY + angle);
  if (!bounds) return { ...comp, rotationY };
  const boxes = [...bounds.members.values()];
  const px = boxes.reduce((sum, b) => sum + b.cx, 0) / boxes.length;
  const pz = boxes.reduce((sum, b) => sum + b.cz, 0) / boxes.length;
  const [rx, rz] = rotate(angle, [comp.position.x - px, comp.position.z - pz]);
  return { ...comp, rotationY, position: { x: px + rx, z: pz + rz } };
}

export type CompositionClamp<T> = { ok: true; comp: T } | { ok: false; reason: 'layout' | 'outside' };

/** Task 64: opt-in structure avoidance for {@link clampComposition} (group move, nudge, drop and new group only). */
export interface CompositionAvoid {
  /** Convex outlines the group's bounding rectangle must stay clear of, normally `room.structures.map((s) => structureCorners(s))`. */
  obstacles: readonly (readonly Vec2[])[];
  /** The group as it is now: the rectangle is slid from there (it stays on its side of a structure, B2). Omitted: nearest free position. */
  from?: Composition | CompositionDraft;
}

/**
 * The group kept inside the room: its bounding rectangle is snapped to nearby walls, columns and interior walls
 * (`snapFootprintToWalls`, within 0.12 m, so a group that fits and is clear of every face comes back unmoved) and clamped
 * into the floor polygon (`clampFootprintToPolygon`). Meant for move, drop, `setRoom` and new groups only: calling it on
 * a load would pull a stored group to a wall. Limitation: it works on the AXIS-ALIGNED bounding rectangle, so a rotated or
 * L-shaped group is kept inside conservatively (it may stop short of a wall its corners would clear). `reason` is `layout` when the
 * group does not lay out and `outside` when the rectangle cannot fit the room at all.
 *
 * Task 64: with `avoid` the clamp is `clampFootprintClear` (stops at columns and interior walls like a room wall, see there). A
 * group whose current bounding rectangle already overlaps an obstacle (an older design, or an L-shaped group around a column)
 * gets no avoidance: it stays as it is when it does not move, and otherwise only the plain snap and room clamp, so it never jumps.
 * Without `avoid` nothing changes: rotate, resize, edit and `reclampGroups` never get it.
 *
 * MOD-FIX-01 C: `options.snap` (default `true`) is the wall snap above. `snap: false` skips `snapFootprintToWalls` and only
 * clamps the rectangle into the room (and past `avoid` obstacles when given), so a fitting group near a wall stays exactly
 * where it is. Rotate and remove-module pass it: snapping is for placement-style moves only (MOD-00 §4: removing an end
 * module keeps the survivors in place).
 *
 * MOD-7 7a-5: the rectangle is that of `compositionPlacementBounds` (member boxes grown by `MODULAR_WALL_CLEARANCE`, plain when
 * that does not fit the room), so a snapped or clamped group stands 5 mm off walls, columns and interior walls and its
 * slightly larger products still validate. With `snap: false` a group flush to a wall therefore moves 5 mm inward once.
 */
export function clampComposition<T extends Composition | CompositionDraft>(
  comp: T,
  rev: ModularSystemRevPayload,
  room: GroupRoom,
  avoid?: CompositionAvoid,
  options?: { snap?: boolean },
): CompositionClamp<T> {
  // MOD-7 7a-5: snap, clamp and the final inside test use the rectangle grown by the wall clearance (plain when that does not
  // fit the room), so the group ends `MODULAR_WALL_CLEARANCE` off a wall, column or interior wall. Only the delta of the
  // rectangle's centre moves the group, so the grown rectangle stands in for the plain one.
  let bounds = compositionPlacementBounds(comp, rev, room.floorPolygon);
  if (!bounds) return { ok: false, reason: 'layout' };
  const plainFrom = avoid?.from ? compositionBounds(avoid.from, rev) : null;
  const plainFromCorners = plainFrom ? footprintCorners(rectFootprint(plainFrom.rect)) : null;
  let obstacles = avoid?.obstacles;
  if (obstacles && avoid?.from && plainFromCorners && bounds.pad > 0) {
    // MOD-7 7a-5: a group standing flush to a column or interior wall (placed before the clearance) is clear of it on its plain
    // rectangle but not on the grown one. `clampFootprintClear` would then find `from` invalid and skip collide-and-slide
    // (it could jump across the obstacle, B2), so this move keeps the plain rectangle.
    const paddedFrom = compositionBounds(avoid.from, rev, { pad: bounds.pad })!;
    const paddedCorners = footprintCorners(rectFootprint(paddedFrom.rect));
    if (!obstacles.some((o) => convexPolygonsOverlap(plainFromCorners, o)) && obstacles.some((o) => convexPolygonsOverlap(paddedCorners, o)))
      bounds = { ...compositionBounds(comp, rev)!, pad: 0 };
  }
  const rect = rectFootprint(bounds.rect);
  const { cx, cz } = rect;
  // `from` is measured on the same (padded or plain) bounds as `rect`: with members at rotations that differ mod 90° (an
  // ottoman at 30°) the grown rectangle's centre is not the plain one's, and a group that does not move must compare equal.
  const fromBounds = avoid?.from && plainFrom ? compositionBounds(avoid.from, rev, { pad: bounds.pad }) : null;
  const from = fromBounds ? { cx: centreOf(fromBounds.rect)[0], cz: centreOf(fromBounds.rect)[1] } : undefined;
  if (obstacles && plainFromCorners && from) {
    // MOD-7 7a-5: this test stays on the PLAIN rectangle: a group standing flush to a column (placed before the clearance)
    // keeps its avoidance; only a real overlap turns it off.
    if (obstacles.some((o) => convexPolygonsOverlap(plainFromCorners, o))) {
      // The group's CURRENT bounding rectangle already overlaps an obstacle (an older design, or an L-shaped group wrapped
      // around a column whose members clear it but whose rectangle does not): the rectangle cannot say where the group may
      // stand, so no avoidance for this move. A group that does not move stays as it is; a moving one gets the plain snap and
      // room clamp, so it never jumps. Validation still reports a real member overlap.
      if (Math.hypot(from.cx - cx, from.cz - cz) < 1e-9) return { ok: true, comp };
      obstacles = undefined;
    }
  }
  const snapped =
    options?.snap === false
      ? rect
      : snapFootprintToWalls(rect, room.floorPolygon, undefined, undefined, structureFaces(room.structures ?? []));
  const target = { ...rect, cx: snapped.cx, cz: snapped.cz };
  const clamped = obstacles
    ? clampFootprintClear(target, room.floorPolygon, { obstacles, ...(from ? { from } : {}) })
    : clampFootprintToPolygon(target, room.floorPolygon);
  if (!footprintInsidePolygon(footprintCorners({ ...rect, cx: clamped.cx, cz: clamped.cz }), room.floorPolygon))
    return { ok: false, reason: 'outside' };
  return { ok: true, comp: moveComposition(comp, rev, { dx: clamped.cx - cx, dz: clamped.cz - cz }) };
}

/** A member's transform before and after, for the guests standing on it. */
interface Pose {
  x: number;
  y: number;
  z: number;
  rotationY: number;
}

/** `guest` carried along with its host: the same rigid motion (rotation about the host, translation, height change). */
function carried(guest: PlacedItem, before: Pose, after: Pose): PlacedItem {
  const turn = after.rotationY - before.rotationY;
  // A pure translation (or height change) is exact: no rotation round trip, so x/z never drift.
  if (turn === 0)
    return {
      ...guest,
      position: { x: guest.position.x + (after.x - before.x), y: guest.position.y + (after.y - before.y), z: guest.position.z + (after.z - before.z) },
    };
  const [lx, lz] = rotate(-before.rotationY, [guest.position.x - before.x, guest.position.z - before.z]);
  const [wx, wz] = rotate(after.rotationY, [lx, lz]);
  return {
    ...guest,
    position: { x: after.x + wx, y: guest.position.y + (after.y - before.y), z: after.z + wz },
    rotationY: normaliseAngle(guest.rotationY + turn),
  };
}

/** Writes new member poses into `scene` and carries the surface guests of those members along. */
function withMemberPoses(scene: SceneDocument, poses: ReadonlyMap<string, Pose>): SceneDocument {
  let changed = false;
  const before = new Map<string, Pose>();
  const items = scene.items.map((item) => {
    const next = poses.get(item.id);
    if (!next) return item;
    before.set(item.id, { ...item.position, rotationY: item.rotationY });
    const same =
      item.position.x === next.x && item.position.y === next.y && item.position.z === next.z && item.rotationY === next.rotationY;
    if (same) return item;
    changed = true;
    return { ...item, position: { x: next.x, y: next.y, z: next.z }, rotationY: next.rotationY };
  });
  if (!changed) return scene;
  return {
    ...scene,
    items: items.map((item) => {
      const host = item.anchor === 'SURFACE' && item.parentItemId ? poses.get(item.parentItemId) : undefined;
      const old = host && item.parentItemId ? before.get(item.parentItemId) : undefined;
      return host && old ? carried(item, old, host) : item;
    }),
  };
}

/**
 * MOD-3b §3.3: writes every member's x, z and rotation from `layoutComposition` and its `y` from `floorElevationAt` (when
 * `room` is given; otherwise `y` is left as it is). Surface guests of the members get their host's rigid transform. The
 * only writer of member transforms. A group that does not lay out, or an unknown id, returns `scene` unchanged.
 */
export function applyCompositionLayout(
  scene: SceneDocument,
  compositionId: string,
  rev: ModularSystemRevPayload,
  room?: Pick<RoomDocument, 'raisedAreas'>,
): SceneDocument {
  const comp = scene.compositions?.find((c) => c.id === compositionId);
  if (!comp) return scene;
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) return scene;
  const byId = new Map(scene.items.map((i) => [i.id, i]));
  const poses = new Map<string, Pose>();
  for (const m of comp.modules) {
    const t = layout.transforms.get(m.itemId);
    const item = byId.get(m.itemId);
    if (!t || !item) continue;
    poses.set(m.itemId, { x: t.x, z: t.z, rotationY: t.rotationY, y: room ? floorElevationAt(room, t.x, t.z) : item.position.y });
  }
  return withMemberPoses(scene, poses);
}

/**
 * MOD-3b §3.2 `load`: re-derives only `y` of every composition member (and its guests) from the room's raised areas.
 * x, z and rotation are never touched, so an unchanged design stays clean.
 */
export function rederiveCompositionY(scene: SceneDocument, room: Pick<RoomDocument, 'raisedAreas'>): SceneDocument {
  const members = new Set((scene.compositions ?? []).flatMap((c) => c.modules.map((m) => m.itemId)));
  if (!members.size) return scene;
  const poses = new Map<string, Pose>();
  for (const item of scene.items)
    if (members.has(item.id))
      poses.set(item.id, { x: item.position.x, z: item.position.z, rotationY: item.rotationY, y: floorElevationAt(room, item.position.x, item.position.z) });
  return withMemberPoses(scene, poses);
}

/** Grid step of the free-spot search, metres. */
const SPOT_STEP = 0.1;
/** At most this many grid points are tried before the search gives up. */
const SPOT_MAX_CANDIDATES = 2000;

/**
 * MOD-9b: `findCompositionSpot`'s fit test, shared with the storage orient-to-wall search (`orientedStorageSpot`) so both
 * judge a spot alike. `offset` is the placement rectangle's centre minus the anchor position, `half` its half extents
 * (`compositionPlacementBounds`, MOD-7 7a-5), and `fits(cx, cz)` says whether that rectangle centred there lies inside the
 * room with every member box clear of floor items (with dims; the group's own members are ignored), columns and interior
 * walls. Null when the group does not lay out.
 */
export interface CompositionSpotProbe {
  offset: { x: number; z: number };
  half: { w: number; d: number };
  fits: (cx: number, cz: number) => boolean;
}

/** {@link CompositionSpotProbe} of `comp` (at its current rotation) in `scene` and `room`. */
export function compositionSpotProbe(
  scene: SceneDocument,
  room: GroupRoom,
  comp: Composition | CompositionDraft,
  rev: ModularSystemRevPayload,
  dims: ReadonlyMap<string, GeometricSize>,
): CompositionSpotProbe | null {
  // MOD-7 7a-5: the member boxes (against items, columns and interior walls) and the room test carry the wall clearance,
  // plain only when the grown rectangle cannot fit the room (`compositionPlacementBounds`). The search runs once: a gap that
  // only the plain boxes would fit is not tried (the capped search stays within its budget).
  const bounds = compositionPlacementBounds(comp, rev, room.floorPolygon);
  if (!bounds) return null;
  const [ox, oz] = centreOf(bounds.rect);
  const offset = { x: ox - comp.position.x, z: oz - comp.position.z };
  const own = new Set(comp.modules.map((m) => m.itemId));
  const obstacles: Vec2[][] = [];
  for (const item of scene.items) {
    if (own.has(item.id) || item.anchor !== 'FLOOR') continue;
    const size = itemDims(item, dims);
    if (!size) continue;
    const { width, depth } = size;
    obstacles.push(
      footprintCorners({ cx: item.position.x, cz: item.position.z, width, depth, rotationY: placedItemRotationY(item, room.floorPolygon) }),
    );
  }
  for (const s of room.structures ?? []) obstacles.push(structureCorners(s));

  const half = { w: (bounds.rect.maxX - bounds.rect.minX) / 2, d: (bounds.rect.maxZ - bounds.rect.minZ) / 2 };
  const memberOffsets = [...bounds.members.values()].map((box) => ({ ...box, dx: box.cx - ox, dz: box.cz - oz }));
  const fits = (cx: number, cz: number): boolean => {
    const rect = footprintCorners({ cx, cz, width: half.w * 2, depth: half.d * 2, rotationY: 0 });
    if (!footprintInsidePolygon(rect, room.floorPolygon)) return false;
    return memberOffsets.every((m) => {
      const corners = footprintCorners({ cx: cx + m.dx, cz: cz + m.dz, width: m.width, depth: m.depth, rotationY: m.rotationY });
      return !obstacles.some((o) => convexPolygonsOverlap(corners, o));
    });
  };
  return { offset, half, fits };
}

/**
 * MOD-3b §3.4: where a group fits. Searches outward from `start` (where the group's bounding rectangle should be centred)
 * for the nearest spot whose rectangle lies inside the room, overlaps no floor item and no column or interior wall, as
 * `findDuplicatePlacement` does for a copy. `dims` is the productId-keyed size catalogue (as `itemDims`); an item with
 * no entry is IGNORED (not avoided). The group's own members (and its id) are ignored. The search is capped
 * (`SPOT_MAX_CANDIDATES` grid points), then `{ok: false}`. `position` is the new anchor position. The fit test is
 * {@link compositionSpotProbe} (MOD-9b).
 */
export function findCompositionSpot(
  scene: SceneDocument,
  room: GroupRoom,
  comp: Composition | CompositionDraft,
  rev: ModularSystemRevPayload,
  dims: ReadonlyMap<string, GeometricSize>,
  start: { x: number; z: number },
): { ok: true; position: { x: number; z: number } } | { ok: false } {
  const probe = compositionSpotProbe(scene, room, comp, rev, dims);
  if (!probe) return { ok: false };
  const { offset, fits } = probe;

  const xs = room.floorPolygon.map((p) => p[0]);
  const zs = room.floorPolygon.map((p) => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  const rings = Math.ceil(span / SPOT_STEP) + 1;
  let tried = 1;
  const found = (cx: number, cz: number) => ({ ok: true as const, position: { x: cx - offset.x, z: cz - offset.z } });
  if (fits(start.x, start.z)) return found(start.x, start.z);
  for (let k = 1; k <= rings; k++) {
    const ring: [number, number][] = [];
    for (let i = -k; i <= k; i++) {
      ring.push([i, -k], [i, k]);
      if (i > -k && i < k) ring.push([-k, i], [k, i]);
    }
    ring.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    for (const [i, j] of ring) {
      if (++tried > SPOT_MAX_CANDIDATES) return { ok: false };
      const cx = start.x + i * SPOT_STEP;
      const cz = start.z + j * SPOT_STEP;
      if (fits(cx, cz)) return found(cx, cz);
    }
  }
  return { ok: false };
}

// ───────────────────────────── revision payload ─────────────────────────────

/** Connector face tolerance (5 mm). */
export const CONNECTOR_FACE_TOLERANCE = 0.005;

const onFace = (c: ModularConnector, { w, d }: ModularModule['footprint']): boolean => {
  const near = (a: number, b: number) => Math.abs(a - b) <= CONNECTOR_FACE_TOLERANCE;
  const within = (v: number, half: number) => Math.abs(v) <= half + CONNECTOR_FACE_TOLERANCE;
  if (c.side === 'LEFT') return near(c.x, -w / 2) && within(c.z, d / 2);
  if (c.side === 'RIGHT') return near(c.x, w / 2) && within(c.z, d / 2);
  // A FRONT connector sits on the front corner on the side it mates: mates LEFT at x = +w/2, mates RIGHT at x = −w/2.
  return near(c.z, d / 2) && near(c.x, c.mates === 'RIGHT' ? -w / 2 : w / 2);
};

const duplicates = (keys: readonly string[]): string[] => [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];

/**
 * §3.4: the cross-field rules of a revision payload, as reason strings (none = valid). The payload is parsed first
 * (`schema:<path>`); then unique keys (`duplicate-module`, `duplicate-connector`, `duplicate-finish`,
 * `duplicate-preset`), preset keys that resolve (`preset-module`), connectors on their face within 5 mm
 * (`connector-face`), FRONT with `mates` (`connector-mates`), OTTOMAN with no connectors and `free` and `free` only
 * on OTTOMAN (`free`), every preset laying out without reasons (`preset-layout`) or self-overlap (`preset-overlap`),
 * and the serialised size (`size`). MOD-9: with the system `kind`, a module type outside `MODULE_TYPES_BY_KIND[kind]`
 * (`type-kind:<module>`) and a free module outside the `FREE_MODULE_KINDS` (`free-kind:<module>`); without a kind the
 * kind rules are not checked (callers that do not know the system).
 */
export function validateModularRevPayload(payload: unknown, kind?: ModularSystemKind): string[] {
  const parsed = ModularSystemRevPayloadSchema.safeParse(payload);
  if (!parsed.success) return parsed.error.issues.map((i) => `schema:${i.path.join('.')}`);
  const rev = parsed.data;
  const errors: string[] = [];
  for (const key of duplicates(rev.modules.map((m) => m.key))) errors.push(`duplicate-module:${key}`);
  for (const key of duplicates(rev.finishes.map((f) => f.key))) errors.push(`duplicate-finish:${key}`);
  for (const key of duplicates(rev.presets.map((p) => p.key))) errors.push(`duplicate-preset:${key}`);
  for (const m of rev.modules) {
    for (const key of duplicates(m.connectors.map((c) => c.key))) errors.push(`duplicate-connector:${m.key}:${key}`);
    for (const c of m.connectors) {
      if (!onFace(c, m.footprint)) errors.push(`connector-face:${m.key}:${c.key}`);
      if ((c.side === 'FRONT') !== (c.mates !== undefined)) errors.push(`connector-mates:${m.key}:${c.key}`);
    }
    if ((m.moduleType === 'OTTOMAN') !== (m.free === true) || (m.moduleType === 'OTTOMAN' && m.connectors.length > 0))
      errors.push(`free:${m.key}`);
    if (kind !== undefined) {
      if (!MODULE_TYPES_BY_KIND[kind].includes(m.moduleType)) errors.push(`type-kind:${m.key}`);
      if (m.free && !FREE_MODULE_KINDS.includes(kind)) errors.push(`free-kind:${m.key}`);
    }
  }
  const keys = new Set(rev.modules.map((m) => m.key));
  for (const preset of rev.presets) {
    const unknown = preset.chain.filter((k) => !keys.has(k));
    if (unknown.length) {
      for (const k of new Set(unknown)) errors.push(`preset-module:${preset.key}:${k}`);
      continue;
    }
    let n = 0;
    const chain = chainModules(rev, preset.chain, () => `m${n++}`);
    if (!chain.ok) {
      errors.push(`preset-layout:${preset.key}:${chain.reason}`);
      continue;
    }
    const comp = { anchorItemId: chain.modules[0]!.itemId, modules: chain.modules, position: { x: 0, z: 0 }, rotationY: 0 };
    const layout = layoutComposition(comp, rev);
    if (!layout.ok) errors.push(`preset-layout:${preset.key}:${layout.reasons.join(',')}`);
    else if (selfOverlaps(compositionBounds(comp, rev)!).length) errors.push(`preset-overlap:${preset.key}`);
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MODULAR_LIMITS.payloadBytes) errors.push('size');
  return errors;
}
