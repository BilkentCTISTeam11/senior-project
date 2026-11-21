/**
 * P3-2m: what counts as an outdoor space and as a garden, in one place (the engine used to repeat `kind === 'OUTDOOR' || roomType === 'OUTDOOR'`).
 * - Outdoor: `kind` OUTDOOR, or `roomType` OUTDOOR / TERRACE / GARDEN (a space labelled terrace or garden never gets walls, even on a kind that is not OUTDOOR).
 * - Garden: `roomType` GARDEN, a yard piece on the ground. It is outdoor, but unlike a balcony or terrace it is NOT a slab with a parapet and not part of the
 *   building: no cantilever / loggia model, no balcony door, no walk surface (not walkable yet), no building facade, no plan frame.
 */
export type SpaceTypeLike = { kind: string; roomType: string | null };

export const isOutdoorSpace = (s: SpaceTypeLike): boolean =>
  s.kind === 'OUTDOOR' || s.roomType === 'OUTDOOR' || s.roomType === 'TERRACE' || s.roomType === 'GARDEN';

export const isGardenSpace = (s: { roomType: string | null }): boolean => s.roomType === 'GARDEN';

/** A garden lies this much above the ground plate so the two never share a plane (the plate is the lowest level's underside minus 1 cm). */
export const GARDEN_PLATE_LIFT = 0.005;
