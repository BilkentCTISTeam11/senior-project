import type { AnchorType, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { productKind, type ProductDims } from '../validation';
import { detectGroups, type LayoutGroup } from './groups';
import { densityCells } from './quality';

/** An item that will be solved: no position yet (AI-07 E9e). */
export interface DensityRequest {
  id: string;
  productId: string;
  anchor: AnchorType;
}

/**
 * AI-07 E9e (spec 5 E9e.1, review R10): the pre-solve floor density of a room. `fixedM2` is the union of the scene's non-rug
 * FLOOR footprints and captured floor obstacles on the 10 cm raster of `layoutDensity`; each request adds its own footprint
 * (`areas`: width x depth for a non-rug FLOOR request, 0 otherwise). A tucking seat (validator kind `chair`) that the kind tables
 * seat at a dining table or desk (`detectGroups` without relations, role `seat`) adds 0, as `layoutDensity` leaves out a chair
 * tucked at a table. Requests have no position yet, so they cannot overlap each other or the scene: their areas are summed.
 * `ratio = (fixedM2 + sum(areas)) / freeM2` (0 without free floor). Pure, deterministic, independent of the order of `requests`.
 *
 * Not the same quantity as `layoutDensity` / `densityRatio` (E9e review finding 5), so thresholds do not carry over: (a) a seat
 * is "tucked" here by kind-table group membership (a dining table takes any number of seats), there by geometric overlap with a
 * table footprint; (b) requests are summed here, rasterised there; (c) every request counts here, only placed items there (an
 * overfull room estimates 0.74 here and measures 0.33 after the solve). The E9e cap (0.65) is on this scale.
 */
export interface DensityEstimate {
  ratio: number;
  freeM2: number;
  fixedM2: number;
  areas: Map<string, number>;
  /** The groups of requests and scene items by the kind tables (`detectGroups(…, [])`), for a group-aware drop. */
  groups: LayoutGroup[];
}

export function layoutDensityEstimate(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  requests: readonly DensityRequest[],
): DensityEstimate {
  const { free, used, cellM2 } = densityCells(room, scene, products);
  const groups = detectGroups(
    [
      ...scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
      ...requests.map((r) => ({ id: r.id, productId: r.productId, anchor: r.anchor })),
    ],
    products,
    [],
  );
  const tucked = new Set(
    groups
      .filter((g) => g.type === 'dining' || g.type === 'desk')
      .flatMap((g) => g.members.filter((m) => m.role === 'seat').map((m) => m.id)),
  );
  const areas = new Map<string, number>();
  for (const r of [...requests].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const d = products.get(r.productId);
    const kind = d ? productKind(d, r.anchor) : 'rug';
    const counts = d !== undefined && r.anchor === 'FLOOR' && kind !== 'rug' && !(kind === 'chair' && tucked.has(r.id));
    areas.set(r.id, counts ? d.width * d.depth : 0);
  }
  const freeM2 = free * cellM2;
  const fixedM2 = used * cellM2;
  const total = fixedM2 + [...areas.values()].reduce((a, b) => a + b, 0);
  return { ratio: freeM2 > 0 ? total / freeM2 : 0, freeM2, fixedM2, areas, groups };
}
