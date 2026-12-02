import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, type Footprint } from '../../geometry';
import { itemDims } from '../../itemDims';
import { footprintOf } from '../../validation';
import { layoutKinds } from '../kinds';
import { POPULATION_SETS } from '../graph/registry';
import type { LayoutInput } from '../types';
import { useZoneShape } from '../useZones';

export interface ForeignZone {
  id: string;
  kind: 'sofa' | 'tv' | 'coffee' | 'desk' | 'bed';
  polygon: Vec2[];
  weight: number;
}
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const SOFA_SLUGS = POPULATION_SETS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)
interface Seat { id: string; fp: Footprint; sofa: boolean }
const frontOf = (fp: Footprint): Vec2 => [fp.cx + Math.sin(fp.rotationY) * fp.depth / 2, fp.cz + Math.cos(fp.rotationY) * fp.depth / 2];
function seatForTv(seats: readonly Seat[], tvFront: Vec2): Seat | undefined {
  const angle = (seat: Seat) => {
    const front = frontOf(seat.fp), dx = tvFront[0] - front[0], dz = tvFront[1] - front[1];
    return Math.acos(Math.max(-1, Math.min(1, (Math.sin(seat.fp.rotationY) * dx + Math.cos(seat.fp.rotationY) * dz) / (Math.hypot(dx, dz) || 1))));
  };
  const area = (seat: Seat) => seat.fp.width * seat.fp.depth;
  const primary = [...seats].sort((a, b) => Number(b.sofa) - Number(a.sofa) || area(b) - area(a) || lexical(a.id, b.id))[0];
  if (primary && angle(primary) <= Math.PI / 6 + 1e-6) return primary;
  return [...seats].sort((a, b) => angle(a) - angle(b) || area(b) - area(a) || lexical(a.id, b.id))[0];
}

/**
 * Foreign functional zones crossed by a dining service route. Existing use-zone geometry is reused for sofa fronts, desk chair
 * space and bed sides; coffee/TV zones are explicit geometry. Dining table/chair zones are never included. Exclusions can also
 * remove known own-group ids. Stable ids and order make the weighted crossing flood independent of scene item order.
 */
export function foreignZones(input: LayoutInput, items: readonly PlacedItem[] = input.scene.items, excludeIds: ReadonlySet<string> = new Set()): ForeignZone[] {
  const zones: ForeignZone[] = [], seats: Seat[] = [], tvs: { id: string; fp: Footprint }[] = [];
  for (const item of [...items].sort((a, b) => lexical(a.id, b.id))) {
    if (excludeIds.has(item.id) || item.anchor !== 'FLOOR') continue;
    const dims = itemDims(item, input.products);
    if (!dims) continue;
    const slug = dims.categorySlug ?? '', kinds = layoutKinds(dims, item.anchor);
    const fp = footprintOf(item, dims, input.room.floorPolygon);
    const use = useZoneShape(item, dims, input.room.floorPolygon);
    // Only real sofa-type seats face a TV; a pouf or a bean bag does not define the viewing axis.
    if (SOFA_SLUGS.has(slug)) seats.push({ id: item.id, fp, sofa: POPULATION_SETS.sofa.has(slug) });
    if (slug === 'tv-unitesi') tvs.push({ id: item.id, fp });
    if (SOFA_SLUGS.has(slug) && use?.front) zones.push({ id: `sofa:${item.id}`, kind: 'sofa', polygon: use.front, weight: 1 });
    if (slug === 'calisma-masasi' && use?.front) zones.push({ id: `desk:${item.id}`, kind: 'desk', polygon: use.front, weight: 1 });
    if (kinds.includes('bed') && use) {
      const sides = use.front ? use.zones.filter((zone) => zone !== use.front) : use.zones;
      sides.forEach((polygon, index) => zones.push({ id: `bed:${item.id}:${index}`, kind: 'bed', polygon, weight: 1 }));
    }
    if (slug === 'sehpa') zones.push({ id: `coffee:${item.id}`, kind: 'coffee', polygon: footprintCorners({ ...fp, width: fp.width + 0.7, depth: fp.depth + 0.7 }), weight: 1 });
  }
  for (const tv of tvs) {
    const tvFront = frontOf(tv.fp), seat = seatForTv(seats, tvFront);
    if (!seat) continue;
    const seatFront = frontOf(seat.fp), dx = seatFront[0] - tvFront[0], dz = seatFront[1] - tvFront[1], length = Math.hypot(dx, dz);
    if (length < 1e-6) continue;
    // A rectangle follows the actual front-to-front centreline, even when the main seat is laterally offset.
    const side: Vec2 = [dz / length * tv.fp.width / 2, -dx / length * tv.fp.width / 2];
    zones.push({ id: `tv:${tv.id}:${seat.id}`, kind: 'tv', weight: 2, polygon: [
      [tvFront[0] - side[0], tvFront[1] - side[1]], [tvFront[0] + side[0], tvFront[1] + side[1]],
      [seatFront[0] + side[0], seatFront[1] + side[1]], [seatFront[0] - side[0], seatFront[1] - side[1]],
    ] });
  }
  return zones.sort((a, b) => lexical(a.id, b.id));
}
