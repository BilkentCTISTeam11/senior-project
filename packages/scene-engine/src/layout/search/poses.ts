import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { minCeilingOverFootprint } from '../../ceilingSurface';
import { floorYForFootprint } from '../../floorPlacement';
import { aabbOf, footprintCorners, footprintInsidePolygon, polygonDistance } from '../../geometry';
import { surfaceSpot } from '../../surfacePlacement';
import { wallsOf } from '../../polygon';
import { footprintOf, itemRoomChecker, productKind } from '../../validation';
import { DESIGN_STANDARDS as DS, diningChairFrontTargetM, tvViewingDistance } from '../designStandards';
import { GRAPH_TV_SLUGS } from '../graph/evaluate';
import { buildPieces, tvWidthOf, type Piece } from '../graph/measures';
import { templateById } from '../graph/templates';
import type { ObjectiveContext, Pose2, PreservationPolicy, RelationGraph } from '../graph/types';

const pose = (x: number, z: number, rotationY = 0): Pose2 => ({ x, z, rotationY });
const original = (p: Piece) => pose(p.c[0], p.c[1], p.rot);
const origin = pose(0, 0);
const quarter = Math.PI / 2;

// Compose an offset in the parent's local (+Z front, +X right) frame.
function compose(parent: Pose2, offset: Pose2): Pose2 {
  const c = Math.cos(parent.rotationY), s = Math.sin(parent.rotationY);
  return pose(parent.x + c * offset.x + s * offset.z, parent.z - s * offset.x + c * offset.z,
    parent.rotationY + offset.rotationY);
}

function inverse(p: Pose2): Pose2 {
  return compose(pose(0, 0, -p.rotationY), pose(-p.x, -p.z, 0));
}

interface Link { parent: string; child: string; offset: Pose2 }

/** Balanced rows on opposite long sides, then end seats. All chairs use their own bound table. */
function aroundSlots(table: Piece, chairs: Piece[], mirror: number, work: boolean): Link[] {
  const alongWidth = work || table.dims.width >= table.dims.depth;
  const length = alongWidth ? table.dims.width : table.dims.depth;
  const depth = alongWidth ? table.dims.depth : table.dims.width;
  const width = Math.max(...chairs.map(c => c.dims.width));
  const pitch = Math.max(DS.dining.seatPitchM, width + DS.dining.chairSpacingExtraM);
  const capacity = Math.max(1, Math.floor((length - width + 1e-6) / pitch) + 1);
  const rows = Math.min(chairs.length, 2 * capacity);
  return chairs.map((chair, i) => {
    const end = i >= rows;
    const index = end ? i - rows : i;
    const sign = index % 2 === 0 ? 1 : -1;
    const rowCount = Math.ceil(((end ? chairs.length - rows : rows) - index % 2) / 2);
    const along = (Math.floor(index / 2) - (rowCount - 1) / 2) * pitch;
    const sideLength = end ? depth : length;
    const gap = diningChairFrontTargetM({
      tucks: productKind(chair.dims) === 'chair' && productKind(table.dims) === 'table',
      chairDepthM: chair.dims.depth, tableHeightM: table.dims.height,
      lateralSlackM: sideLength / 2 - Math.abs(along) - chair.dims.width / 2,
    });
    const side = (alongWidth ? 0 : quarter) + (end ? quarter : 0) + (sign * mirror < 0 ? Math.PI : 0);
    const reach = ((end ? length : depth) + chair.dims.depth) / 2 + gap;
    return { parent: table.item.id, child: chair.item.id, offset: compose(pose(0, 0, side), pose(along, reach, Math.PI)) };
  });
}

function relationLinks(graph: RelationGraph, pieces: Map<string, Piece>, members: Set<string>, mirror: number): Link[] {
  const links: Link[] = [];
  const tables = new Map<string, Piece[]>();
  const all = [...pieces.values()];
  const sideCounts = new Map<string, number>();
  const sideOf = (id: string) => {
    const count = sideCounts.get(id) ?? 0;
    sideCounts.set(id, count + 1);
    return mirror * (count % 2 ? -1 : 1);
  };
  const edges = graph.edges.filter(e => e.status === 'bound' && (members.has(e.source) || members.has(e.target)));
  for (const edge of edges) {
    const template = templateById(edge.templateId);
    if (!template.purposes.includes('generation')) continue;
    const s = pieces.get(edge.source);
    const group = graph.groups.find(g => g.id === edge.target);
    const targetId = group?.anchorIds[0] ?? edge.target;
    const t = pieces.get(targetId);
    if (!s || !t || s === t) continue;
    const link = (parent: Piece, child: Piece, offset: Pose2) => links.push({ parent: parent.item.id, child: child.item.id, offset });
    if (template.measure === 'chairFacingDeg') {
      const chairs = tables.get(targetId) ?? [];
      chairs.push(s);
      tables.set(targetId, chairs);
    } else if (template.measure === 'viewDistance') {
      const gap = tvViewingDistance(tvWidthOf(t, all, GRAPH_TV_SLUGS)).target;
      link(s, t, pose(0, gap + (s.dims.depth + t.dims.depth) / 2, Math.PI));
    } else if (template.measure === 'coffeeEdgeGap' && template.tiers.target !== undefined) {
      const main = graph.groups.find(g => g.id === edge.groupId)?.anchorIds.includes(edge.source);
      if (main) link(s, t, pose(0, (s.dims.depth + t.dims.depth) / 2 + DS.coffeeTable.gapM.target));
      else {
        const side = sideOf(targetId);
        link(t, s, pose(side * ((s.dims.depth + t.dims.width) / 2 + DS.coffeeTable.gapM.target), 0, -side * quarter));
      }
    } else if (template.primitive === 'beside') {
      link(t, s, pose(sideOf(targetId) * ((s.dims.width + t.dims.width) / 2 + DS.bed.nightstandGapM.target),
        (s.dims.depth - t.dims.depth) / 2));
    } else if (template.primitive === 'centeredOn') {
      link(t, s, origin);
    } else if (template.primitive === 'near' && template.measure === 'edgeGap') {
      const [parent, child] = template.source.role === 'readingSeat' ? [s, t] : [t, s];
      link(parent, child, pose(sideOf(parent.item.id) * ((parent.dims.width + child.dims.width) / 2 + DS.wall.seatEndClearM), 0));
    }
  }
  for (const [id, chairs] of tables) {
    chairs.sort((a, b) => a.item.id < b.item.id ? -1 : 1);
    links.push(...aroundSlots(pieces.get(id)!, chairs, mirror, graph.roles.some(r => r.nodeId === id && r.role === 'workSurface')));
  }
  return links;
}

/** Anchor-relative group plan. Unconstrained pieces retain their seed offset. */
function offsetsOf(anchor: Piece, members: Set<string>, pieces: Map<string, Piece>, links: Link[]): Map<string, Pose2> {
  const offsets = new Map([[anchor.item.id, origin]]);
  const queue = [anchor.item.id];
  for (const id of queue) {
    for (const { parent, child, offset } of links) {
      if (parent !== id && child !== id) continue;
      const next = parent === id ? child : parent;
      if (!members.has(next) || offsets.has(next)) continue;
      offsets.set(next, compose(offsets.get(id)!, parent === id ? offset : inverse(offset)));
      queue.push(next);
    }
  }
  const frame = inverse(original(anchor));
  for (const id of members) if (!offsets.has(id)) offsets.set(id, compose(frame, original(pieces.get(id)!)));
  return offsets;
}

/** Wall slots use each real segment's inward normal. Grid cells offer interior zones even in rooms with no opposing walls. */
function* zoneSlots(anchor: Piece, polygon: Vec2[], wallFirst: boolean): Generator<Pose2> {
  const bounds = aabbOf(polygon);
  function* grid() {
    for (const z of [0.5, 0.25, 0.75]) for (const x of [0.5, 0.25, 0.75]) {
      for (let i = 0; i < 4; i++) yield pose(bounds.minX + (bounds.maxX - bounds.minX) * x,
        bounds.minZ + (bounds.maxZ - bounds.minZ) * z, anchor.rot + i * quarter);
    }
  }
  if (!wallFirst) yield* grid();
  for (const fraction of [0.5, 0.25, 0.75]) for (const wall of wallsOf(polygon)) {
    if (wall.length < anchor.dims.width) continue;
    const along = anchor.dims.width / 2 + fraction * (wall.length - anchor.dims.width);
    const [nx, nz] = wall.inwardNormal;
    yield pose(wall.start[0] + wall.dir[0] * along + nx * anchor.dims.depth / 2,
      wall.start[1] + wall.dir[1] * along + nz * anchor.dims.depth / 2, Math.atan2(nx, nz));
  }
  if (wallFirst) yield* grid();
}

function supportTrees(scene: SceneDocument, roots: Set<string>) {
  const children = new Map<string, PlacedItem[]>();
  for (const item of scene.items) if (item.parentItemId) {
    const siblings = children.get(item.parentItemId) ?? [];
    siblings.push(item);
    children.set(item.parentItemId, siblings);
  }
  const trees = new Map<string, PlacedItem[]>();
  for (const id of roots) {
    const tree: PlacedItem[] = [];
    const seen = new Set([id]);
    const queue = [id];
    for (const parent of queue) for (const item of children.get(parent) ?? []) {
      if (seen.has(item.id)) continue;
      seen.add(item.id); tree.push(item); queue.push(item.id);
    }
    trees.set(id, tree);
  }
  return trees;
}

/** Enumerate complete scenes under the supplied assignment. Final hard validation and objective comparison belong to selection. */
export function groupVariants(scene: SceneDocument, ids: readonly string[], anchorId: string, graph: RelationGraph,
  ctx: ObjectiveContext, policy: PreservationPolicy, limit: number, expired = () => false): SceneDocument[] {
  if (!(limit >= 1)) return [];
  const polygon = ctx.room.floorPolygon;
  const pieces = buildPieces(scene, ctx.room, ctx.products);
  const supports: SceneDocument[] = [];
  for (const id of ids) {
    const guest = pieces.get(id);
    const host = guest?.item.parentItemId ? pieces.get(guest.item.parentItemId) : undefined;
    if (!host || !guest || guest.item.anchor !== 'SURFACE' || !policy.scope.has(id) || policy.locked.has(id)
      || scene.items.some(i => i.parentItemId === id)) continue;
    const spot = surfaceSpot(host.item, host.dims, guest.item, guest.dims, polygon);
    if (spot && Math.hypot(spot.position.x-guest.c[0], spot.position.y-guest.item.position.y, spot.position.z-guest.c[1]) > 1e-6)
      supports.push({ ...scene, items:scene.items.map(i => i.id === id ? { ...i, position:spot.position, rotationY:spot.rotationY } : i) });
    if (supports.length >= limit) break;
  }
  const anchor = pieces.get(anchorId);
  if (!anchor || anchor.item.parentItemId || !ids.includes(anchorId)) return supports;
  const members = new Set(ids.filter(id => pieces.has(id) && !pieces.get(id)!.item.parentItemId));
  const trees = supportTrees(scene, members);
  const movable = new Set([...members].filter(id => {
    const item = pieces.get(id)!.item;
    return (item.anchor === 'FLOOR' || item.anchor === 'CEILING') && !item.host && !item.runId && !item.compositionId
      && policy.scope.has(id) && (!policy.targeted || policy.targeted.ids.has(id))
      && ![item, ...trees.get(id)!].some(i => policy.locked.has(i.id) || !policy.scope.has(i.id) || policy.targeted?.referenceId === i.id);
  }));
  if (!movable.size) return supports;
  const wallFirst = graph.edges.some(e => e.source === anchorId && e.target === 'wall' && e.status === 'bound');
  const stationary = [...pieces.values()].filter(p => p.floor && !p.rug && !members.has(p.item.id));
  const checkRoom = itemRoomChecker(ctx.room, scene, ctx.products);
  const accepted: { scene: SceneDocument; clearance: number; priority: number }[] = [];
  const seen = new Set<string>();
  const baseline = new Map(ctx.baseline.items.map(i => [i.id, i]));

  for (const mirror of [1, -1]) {
    const links = relationLinks(graph, pieces, members, mirror);
    const offsets = offsetsOf(anchor, members, pieces, links);
    const fixed: Pose2[] = [], relative: Pose2[] = [];
    for (const [id, offset] of offsets) {
      if (!movable.has(id)) fixed.push(compose(original(pieces.get(id)!), inverse(offset)));
    }
    for (const { parent, child, offset } of links) {
      if (members.has(parent) === members.has(child)) continue;
      const internal = members.has(parent) ? parent : child;
      const external = pieces.get(internal === parent ? child : parent)!;
      const destination = compose(original(external), internal === child ? offset : inverse(offset));
      relative.push(compose(destination, inverse(offsets.get(internal)!)));
    }
    const slots = fixed.length ? fixed : [...relative, original(anchor), ...zoneSlots(anchor, polygon, wallFirst)];
    for (const [index, slot] of slots.entries()) {
      if (expired() || index >= 8 * limit + 8) break;
      const changed = new Map<string, PlacedItem>();
      let clearance = DS.zones.separationM.preferred as number;
      let feasible = true;
      for (const id of movable) {
        const p = pieces.get(id)!, old = p.item, next = compose(slot, offsets.get(id)!);
        if (Math.hypot(next.x - old.position.x, next.z - old.position.z) < 1e-7
          && Math.abs(Math.sin((next.rotationY - old.rotationY) / 2)) < 1e-7) continue;
        const moved = { ...old, rotationY: Math.atan2(Math.sin(next.rotationY), Math.cos(next.rotationY)),
          position: { ...old.position, x: next.x, z: next.z } };
        const fp = footprintOf(moved, p.dims, polygon), corners = footprintCorners(fp);
        if (!footprintInsidePolygon(corners, polygon)) { feasible = false; break; }
        moved.position.y = old.anchor === 'FLOOR' ? floorYForFootprint(ctx.room, fp) : minCeilingOverFootprint(ctx.room, corners) - p.dims.height;
        changed.set(id, moved);
        if (p.floor && !p.rug) for (const other of stationary) clearance = Math.min(clearance, polygonDistance(corners, other.shape));
        const transform = compose(next, inverse(original(p)));
        for (const guest of trees.get(id)!) {
          const carried = compose(transform, pose(guest.position.x, guest.position.z, guest.rotationY));
          changed.set(guest.id, { ...guest, rotationY: carried.rotationY, position: { x: carried.x, z: carried.z,
            y: guest.position.y + moved.position.y - old.position.y } });
        }
      }
      if (!feasible || !changed.size) continue;
      if ([...changed].some(([id, item]) => {
        const cap = policy.maxDisplacementM?.[id], start = baseline.get(id)?.position;
        return cap !== undefined && start && Math.hypot(item.position.x - start.x, item.position.y - start.y, item.position.z - start.z) > cap + 1e-7;
      })) continue;
      const candidate = { ...scene, items: scene.items.map(i => changed.get(i.id) ?? i) };
      const key = candidate.items.filter(i => changed.has(i.id)).map(i => [i.id, i.position.x.toFixed(5), i.position.z.toFixed(5),
        Math.cos(i.rotationY).toFixed(5), Math.sin(i.rotationY).toFixed(5)]).map(row => JSON.stringify(row)).join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      if (checkRoom(candidate, changed.keys()).some(issue => issue.severity === 'BLOCK')) continue;
      accepted.push({ scene: candidate, clearance, priority: index < relative.length || fixed.length ? 0 : 1 });
    }
  }
  accepted.sort((a, b) => a.priority - b.priority || b.clearance - a.clearance);
  return [...supports, ...accepted.map(entry => entry.scene)].slice(0, Math.floor(limit));
}
