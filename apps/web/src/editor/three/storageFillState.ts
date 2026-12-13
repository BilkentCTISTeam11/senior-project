/**
 * CV3-09 §7.5 — the interior fill of one storage item as at most two instanced draws (BOX, GARMENT): which instances show for a
 * given pose, the one folded stack per pulled-out drawer (09e deferral), and the scene cap. No React, no view store: the mesh
 * passes the current animated values of its motion groups.
 *
 * A zone's fill shows when the zone is `OPEN`, or `GLASS` with a clear tint, or is uncovered by a group that has left rest (from the
 * first frame of the opening to the last of the closing). A sliding module's panels cover every zone (`behindPanels`, false for
 * `alt-glass`, as in the closed mesh filter). Instances are written by `InstanceWriter`; counts are set, never hidden per instance.
 */
import { Group, type InstancedMesh, type BufferGeometry, type MeshStandardMaterial, type Texture } from 'three';
import {
  FILL_BOX_MESH,
  FILL_CAPS,
  FILL_GARMENT_MESH,
  FILL_TINTS,
  PART_LENGTH_AXIS,
  PART_WIDTH_AXIS,
  fillGroups,
  fillRng,
  shelfCellKey,
  storageFill,
  type FillInstance,
  type FillKind,
  type MotionGroup,
  type Part,
  type PartAxis,
  type ResolvedInterior,
} from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { toGeometry } from './meshData';
import { createFillMaterial, createInstancedBoxes, InstanceWriter } from './instancedBoxes';

export interface FillRuleInput {
  interior: ResolvedInterior;
  groups: readonly MotionGroup[];
  /** A sliding module whose panels are all opaque. */
  behindPanels: boolean;
  glassTint: string | undefined;
}

export interface FillRule {
  /** Zones whose fill shows whatever is open. */
  always: ReadonlySet<string>;
  /** Zone key -> the groups that uncover it. */
  uncoveredBy: ReadonlyMap<string, readonly string[]>;
}

export function fillRule({ interior, groups, behindPanels, glassTint }: FillRuleInput): FillRule {
  const always = new Set<string>();
  for (const bay of interior.bays)
    for (const zone of bay.zones) if (!behindPanels && (zone.front === 'OPEN' || (zone.front === 'GLASS' && (glassTint ?? 'clear') === 'clear'))) always.add(zone.key);
  const uncoveredBy = new Map<string, string[]>();
  for (const g of groups) for (const z of g.zones) uncoveredBy.set(z, [...(uncoveredBy.get(z) ?? []), g.key]);
  return { always, uncoveredBy };
}

export const zoneShown = (rule: FillRule, zone: string, values: Readonly<Record<string, number>>): boolean =>
  rule.always.has(zone) || (rule.uncoveredBy.get(zone) ?? []).some((key) => (values[key] ?? 0) !== 0);

// ───────────────────────────── drawer stacks ─────────────────────────────

const U = 10_000;
const extent = (p: Part): [number, number][] => {
  const ext: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, i) => [p.positionMm[i]! - ext[a] / 2, p.positionMm[i]! + ext[a] / 2]);
};

/** A drawer's folded stack: the box lies in the drawer's own coordinates; it moves with the drawer by `travel * value`. */
export interface DrawerStack {
  group: string;
  travel: number;
  instance: FillInstance;
}

/**
 * One folded stack (a 250 x 60-180 x 350 mm style box, scaled to the drawer) per drawer, seeded by item id and drawer key. The
 * drawer's inner box is read off its hidden `DRAWER_BOX` parts (two sides, a bottom, a back); a drawer without a box (a zone too
 * low, `travel` 0) has none.
 */
export function drawerStacks(parts: readonly Part[], groups: readonly MotionGroup[], seed: string): DrawerStack[] {
  const out: DrawerStack[] = [];
  for (const g of groups) {
    if (g.kind !== 'PULL' || !g.travel) continue;
    const box = parts.filter((p) => p.group === g.key && p.role === 'DRAWER_BOX');
    const sides = box.filter((p) => p.thicknessAxis === 'x').sort((a, b) => extent(a)[0]![0] - extent(b)[0]![0]);
    const bottom = box.find((p) => p.thicknessAxis === 'y');
    const back = box.find((p) => p.thicknessAxis === 'z');
    if (sides.length < 2 || !bottom || !back) continue;
    const x0 = extent(sides[0]!)[0]![1];
    const x1 = extent(sides[sides.length - 1]!)[0]![0];
    const y0 = extent(bottom)[1]![1];
    const y1 = Math.max(...sides.map((s) => extent(s)[1]![1]));
    const z0 = extent(back)[2]![1];
    const z1 = Math.max(...sides.map((s) => extent(s)[2]![1]));
    const rng = fillRng(seed, g.key, 'drawer');
    const w = Math.round((x1 - x0) * 0.8);
    const d = Math.round((z1 - z0) * 0.8);
    const h = Math.round(Math.min((y1 - y0) * 0.7, 600 + rng() * 1200));
    if (w <= 0 || d <= 0 || h <= 0) continue;
    out.push({
      group: g.key,
      travel: g.travel,
      instance: {
        kind: 'BOX',
        zone: g.key,
        positionMm: [Math.round((x0 + x1) / 2), Math.round(y0 + 10 + h / 2), Math.round((z0 + z1) / 2)],
        sizeMm: [w, h, d],
        tint: Math.floor(rng() * FILL_TINTS),
        rotYDeg: 0,
        rotZDeg: 0,
      },
    });
  }
  return out;
}

// ───────────────────────────── shelf guests (CV3-09s §3.6) ─────────────────────────────

/**
 * The shelf cells of `hostId` that hold a SURFACE guest, as one sorted, comma-joined string of `shelfCellKey`s ('' when none): a
 * primitive, so a store selector only re-renders (and the fill only rebuilds) when a guest is added to, moved between or taken off
 * a cell of this host.
 */
export function reservedShelfKey(items: readonly Pick<PlacedItem, 'anchor' | 'parentItemId' | 'shelf'>[], hostId: string): string {
  const keys = new Set<string>();
  for (const i of items) if (i.anchor === 'SURFACE' && i.parentItemId === hostId && i.shelf) keys.add(shelfCellKey(i.shelf));
  return [...keys].sort().join(',');
}

/** The set `storageFill` takes as `reserved`, from `reservedShelfKey`. */
export const reservedShelfCells = (key: string): ReadonlySet<string> => new Set(key ? key.split(',') : []);

// ───────────────────────────── the fill ─────────────────────────────

interface KindState {
  mesh: InstancedMesh;
  geometry: BufferGeometry;
  matrices: Float32Array;
  tints: Uint8Array;
  zones: string[];
  stacks: (DrawerStack | undefined)[];
  writer: InstanceWriter;
}

export interface StorageFillInput {
  parts: readonly Part[];
  interior: ResolvedInterior;
  groups: readonly MotionGroup[];
  seed: string;
  decor: 'auto' | 'none';
  behindPanels: boolean;
  glassTint: string | undefined;
  /** CV3-09s §3.6: shelf cells (`b2z1:0`) holding a hosted guest; they get no fill. */
  reserved?: ReadonlySet<string>;
  /** CV3-09r review: the shared room environment (as on the cabinet materials); absent or null = unlit by it. */
  environment?: Texture | null;
}

export class StorageFill {
  readonly group = new Group();
  /** At most two: the BOX draw and the GARMENT draw. */
  readonly meshes: InstancedMesh[] = [];
  private readonly kinds = new Map<FillKind, KindState>();
  private readonly materials = new Map<FillKind, ReturnType<typeof createFillMaterial>>();
  private readonly rule: FillRule;
  private values: Readonly<Record<string, number>> = {};
  private enabled = true;
  /** Instances the pose shows, whether or not the scene cap lets them draw. */
  wanted = 0;

  constructor(input: StorageFillInput) {
    this.group.name = 'storage-fill';
    this.rule = fillRule(input);
    const base = input.decor === 'none' ? [] : storageFill({ parts: [...input.parts] }, input.interior, input.seed, { decor: input.decor, ...(input.reserved?.size ? { reserved: input.reserved } : {}) });
    // Drawer stacks count against the BOX cap (09e deferral): the stacks of the last drawers drop when it is full.
    const room = Math.max(0, FILL_CAPS.box - base.filter((i) => i.kind === 'BOX').length);
    const stacks = input.decor === 'none' ? [] : drawerStacks(input.parts, input.groups, input.seed).slice(0, room);
    const all = [...base, ...stacks.map((s) => s.instance)];
    const stackOf = new Map(stacks.map((s) => [s.instance, s]));
    for (const g of fillGroups(all)) {
      const list = all.filter((i) => i.kind === g.kind);
      const geometry = toGeometry(g.kind === 'BOX' ? FILL_BOX_MESH : FILL_GARMENT_MESH);
      const material = createFillMaterial(input.environment ?? null);
      const mesh = createInstancedBoxes(geometry, material, g.count, `storage-fill-${g.kind.toLowerCase()}`);
      this.materials.set(g.kind, material);
      this.kinds.set(g.kind, { mesh, geometry, matrices: g.matrices, tints: g.tints, zones: list.map((i) => i.zone), stacks: list.map((i) => stackOf.get(i)), writer: new InstanceWriter(mesh) });
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    this.update({});
  }

  /** The fill's materials by kind (for the day/night environment strength). */
  materialRecord(): Record<string, MeshStandardMaterial> {
    return Object.fromEntries(this.materials);
  }

  /** The scene cap: a disabled fill draws nothing but keeps counting what it would show. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.update(this.values);
  }

  /** Rewrites the shown instances for the current animated values of the motion groups; returns the number of instances wanted. */
  update(values: Readonly<Record<string, number>>): number {
    this.values = values;
    let wanted = 0;
    for (const k of this.kinds.values()) {
      for (let n = 0; n < k.zones.length; n++) {
        const stack = k.stacks[n];
        const shown = stack ? (values[stack.group] ?? 0) !== 0 : zoneShown(this.rule, k.zones[n]!, values);
        if (!shown) continue;
        wanted++;
        if (this.enabled) k.writer.push(k.matrices, n, k.tints[n]!, stack ? (stack.travel * (values[stack.group] ?? 0)) / U : 0);
      }
      k.writer.end();
      if (!this.enabled) k.mesh.count = 0;
    }
    this.wanted = wanted;
    return wanted;
  }

  /** Releases the GPU resources only; the draws stay in `group`, so a fill the dev root disposed and then keeps using (StrictMode re-runs effects) still shows and re-uploads. */
  dispose(): void {
    for (const k of this.kinds.values()) {
      k.geometry.dispose();
      k.mesh.dispose();
    }
    this.materials.forEach((m) => m.dispose());
  }
}

// ───────────────────────────── scene cap ─────────────────────────────

export const FILL_SCENE_CAP = { phone: 800, desktop: 3000 } as const;

export interface FillCapEntry {
  /** Squared distance to the camera target. */
  distance: number;
  wanted: number;
  setEnabled(enabled: boolean): void;
}

/** Nearest items keep their fill while the running total stays within `cap`; that item and every farther one drop theirs. */
export function applyFillSceneCap(entries: readonly FillCapEntry[], cap: number): void {
  let total = 0;
  let dropped = false;
  for (const e of [...entries].sort((a, b) => a.distance - b.distance)) {
    total += e.wanted;
    if (total > cap) dropped = true;
    e.setEnabled(!dropped);
  }
}
