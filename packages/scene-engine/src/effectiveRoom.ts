/**
 * LV-8 ADR-1 stage 1b §3: `effectiveRoom(room, scene)` = the room's facts plus the design's layer, as a phantom-branded
 * `DesignRoom`. Pure, deterministic, memoised, never mutates. Readers that evaluate a DESIGN (validation, placement, the 3D shell,
 * cost) take the effective room; capture and room-editor code keeps reading the raw room (facts).
 */
import { DESIGN_ID_PREFIX, type DesignZone, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { EMPTY_DESIGN, resolveDesign, type ResolvedDesign } from './designZones';

/**
 * A room that has been through `effectiveRoom`. A phantom type: the brand lives in a module `WeakMap`, NOT on the object, so a
 * spread (`{ ...designRoom }`) is plain `RoomDocument` data again and cannot carry a stale brand (and `designOf` then reads nothing).
 */
export type DesignRoom = RoomDocument & { readonly __designRoom: never };

interface Brand {
  /** The raw room the effective room was built from. */
  source: RoomDocument;
  /** The layer it was built for (undefined = no layer). */
  zones: readonly DesignZone[] | undefined;
  design: ResolvedDesign;
}
const brands = new WeakMap<object, Brand>();
/** raw room -> layer array -> effective room (arrays the layer does not touch are reused by identity inside each). */
const memo = new WeakMap<object, WeakMap<object, DesignRoom>>();

const synthetic = (item: { id: string }): boolean => item.id.startsWith(DESIGN_ID_PREFIX);
function withoutDesignEntries(room: RoomDocument): RoomDocument {
  if (!room.raisedAreas.some(synthetic) && !room.ceilingAreas.some(synthetic) && !(room.structures ?? []).some(synthetic) && !(room.openings ?? []).some(synthetic)) return room;
  return {
    ...room,
    raisedAreas: room.raisedAreas.filter((a) => !synthetic(a)),
    ceilingAreas: room.ceilingAreas.filter((a) => !synthetic(a)),
    // LV-8f-4: designed wall openings are `dz:` entries of `openings`.
    openings: room.openings.filter((o) => !synthetic(o)),
    ...(room.structures ? { structures: room.structures.filter((s) => !synthetic(s)) } : {}),
  };
}

type LayerScene = Pick<SceneDocument, 'designZones'>;

/**
 * No layer (absent or empty `designZones`): returns `room` itself, the same object (byte-identical outputs, every golden unchanged).
 * With a layer: a new room whose lists are the facts first, then what the design adds (ids `dz:<zoneId>[:<n>]`). Idempotent and
 * safe on a room that is already effective: it is re-derived from its raw source for the scene given, so
 * `effectiveRoom(effectiveRoom(r, s1), s2) === effectiveRoom(r, s2)` and a layer is never merged twice.
 */
export function effectiveRoom(roomIn: RoomDocument, scene: LayerScene | undefined): DesignRoom {
  const zones = scene?.designZones?.length ? scene.designZones : undefined;
  // A copy of an effective room (a spread, a parse) lost its brand but still holds `dz:` ids: it is idempotent by CONTENT, so the
  // synthetic entries are stripped first and the layer is merged once (never twice). The ceiling frame cannot be told apart and stays.
  const room = brands.has(roomIn) ? roomIn : withoutDesignEntries(roomIn);
  const known = brands.get(room);
  if (known && known.zones === zones) return room as DesignRoom;
  const source = known ? known.source : room;
  if (!zones) {
    if (!brands.has(source)) brands.set(source, { source, zones: undefined, design: EMPTY_DESIGN });
    return source as DesignRoom;
  }
  let byZones = memo.get(source);
  if (!byZones) memo.set(source, (byZones = new WeakMap()));
  const hit = byZones.get(zones);
  if (hit) return hit;
  const { room: merged, design } = resolveDesign(source, zones);
  const effective = merged as DesignRoom;
  brands.set(effective, { source, zones, design });
  byZones.set(zones, effective);
  return effective;
}

/** What the layer contributes beyond the merged lists. A room that never went through `effectiveRoom` (or lost its brand) has none. */
export function designOf(room: DesignRoom): ResolvedDesign {
  return brands.get(room)?.design ?? EMPTY_DESIGN;
}

/** The raw room behind an effective one (itself for a room without a layer). For readers that must see facts only. */
export function factsOf(room: DesignRoom | RoomDocument): RoomDocument {
  return brands.get(room)?.source ?? room;
}
