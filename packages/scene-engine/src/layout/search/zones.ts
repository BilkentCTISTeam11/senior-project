import type { SceneDocument, Vec2 } from '@keyif/scene-schema';
import { aabbOf, distanceToBoundary } from '../../geometry';
import { pointInPolygon, wallsOf } from '../../polygon';
import { structureCorners } from '../../structures';
import { buildPieces } from '../graph/measures';
import type { ObjectiveContext, PreservationPolicy, RelationGraph } from '../graph/types';

export interface ZoneGroup { ids: string[]; anchorId: string; centre: Vec2 }
export interface ZonePlan { id: string; groups: ZoneGroup[] }
const distance = (a: Vec2, b: Vec2) => Math.hypot(a[0]-b[0], a[1]-b[1]);

/** Plan soft reservation centres using farthest-first allocation over the actual free polygon. The final validator decides feasibility. */
export function zonePlans(scene: SceneDocument, graph: RelationGraph, ctx: ObjectiveContext, policy: PreservationPolicy, limit: number): ZonePlan[] {
  if (!limit) return [];
  const pieces = buildPieces(scene, ctx.room, ctx.products);
  const ordered = [...scene.items].sort((a,b) => a.id.localeCompare(b.id));
  const claimed = new Set<string>();
  const groups: (ZoneGroup & { radius: number; fixed: boolean })[] = [];
  function add(anchorId: string, members: readonly string[]) {
    const anchor = pieces.get(anchorId);
    if (!anchor || claimed.has(anchorId) || anchor.item.parentItemId) return;
    const ids = new Set(members.filter(id => pieces.has(id) && !claimed.has(id)));
    for (let count = -1; count !== ids.size;) {
      count = ids.size;
      for (const i of ordered) if (i.parentItemId && ids.has(i.parentItemId)) ids.add(i.id);
    }
    for (const id of ids) claimed.add(id);
    if (![...ids].some(id => policy.scope.has(id) && !policy.locked.has(id))) return;
    const area = [...ids].reduce((n,id) => { const p = pieces.get(id); return n + (p?.floor && !p.rug ? p.dims.width * p.dims.depth : 0); }, 0);
    groups.push({ anchorId, ids: [...ids].sort(), centre: anchor.c, radius: Math.sqrt(area / Math.PI), fixed: policy.locked.has(anchorId) || !policy.scope.has(anchorId) });
  }
  for (const g of [...graph.groups].sort((a,b) => a.id.localeCompare(b.id))) {
    const anchor = g.anchorIds.find(id => pieces.has(id) && !claimed.has(id));
    if (anchor) add(anchor, [...g.anchorIds, ...g.members.map(m => m.nodeId), ...(g.focalId ? [g.focalId] : [])]);
  }
  for (const i of ordered) add(i.id, [i.id]);
  groups.sort((a,b) => Number(b.fixed)-Number(a.fixed) || b.radius-a.radius || a.anchorId.localeCompare(b.anchorId));
  if (!groups.length) return [];
  const plans: ZonePlan[] = [{ id: 'existing', groups }];
  const poly = ctx.room.floorPolygon, bounds = aabbOf(poly), walls = wallsOf(poly);
  const obstacles = [...(ctx.room.structures ?? []).map(s => structureCorners(s)), ...[...pieces.values()].filter(p => p.floor && !p.rug && (!policy.scope.has(p.item.id) || policy.locked.has(p.item.id))).map(p => p.shape)];
  const openings: Vec2[] = ctx.room.openings.flatMap(o => {
    const w = walls[o.wallIndex];
    if (!w) return [];
    const along = o.offset + o.width / 2;
    return [[w.start[0]+along*w.dir[0], w.start[1]+along*w.dir[1]] as Vec2];
  });
  const cells: { p: Vec2; free: number }[] = [];
  for (let x=0; x<5; x++) for (let z=0; z<5; z++) {
    const p: Vec2 = [bounds.minX+(x+0.5)*(bounds.maxX-bounds.minX)/5, bounds.minZ+(z+0.5)*(bounds.maxZ-bounds.minZ)/5];
    if (!pointInPolygon(p,poly) || obstacles.some(s => pointInPolygon(p,s))) continue;
    cells.push({ p, free: Math.min(distanceToBoundary(p,poly), ...obstacles.map(s => distanceToBoundary(p,s)), ...openings.map(o => distance(o,p))) });
  }
  const signatures = new Set<string>();
  for (let k=1; k<limit && cells.length; k++) {
    const assigned: { centre: Vec2; radius: number }[] = [];
    const next = groups.map(g => {
      const rated = cells.map(c => ({ p:c.p, space: Math.min(c.free-g.radius, ...assigned.map(a => distance(a.centre,c.p)-a.radius-g.radius)) }));
      rated.sort((a,b) => b.space-a.space || a.p[0]-b.p[0] || a.p[1]-b.p[1]);
      const centre = g.fixed ? g.centre : rated[assigned.length === 0 ? ((k-1)*3)%rated.length : 0]!.p;
      assigned.push({ centre, radius:g.radius });
      return { ...g, centre };
    });
    const signature = JSON.stringify(next.map(g => g.centre));
    if (!signatures.has(signature)) plans.push({ id: 'allocation-'+k, groups: next });
    signatures.add(signature);
  }
  return plans;
}
