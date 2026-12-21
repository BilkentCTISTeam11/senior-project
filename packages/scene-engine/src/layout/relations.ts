import { z } from 'zod';
import { footprintInsidePolygon } from '../geometry';
import { validatePolygon } from '../polygon';
import { productKind } from '../validation';
import type { LayoutInput } from './types';

const ItemId = z.string().min(1).max(128);
const WallIndex = z.number().int().nonnegative();
/**
 * S1.2: how much a vague comparative or directional request moves ("a little closer", "a bit to the left"). `default` is also what
 * an absent amount means. The metre values are the PROVISIONAL preference targets of `DESIGN_STANDARDS.targeted.comparativeStepM`.
 */
export const COMPARATIVE_AMOUNTS = ['slight', 'little', 'default', 'significant'] as const;
export type ComparativeAmount = (typeof COMPARATIVE_AMOUNTS)[number];
/** Directions measured in the camera frame (needs the request's view heading), the plan frame, or relative to a reference item. */
export const VIEW_DIRECTIONS = ['left', 'right', 'forward', 'backward'] as const;
export const WORLD_DIRECTIONS = ['north', 'south', 'east', 'west'] as const;
export const REFERENCE_DIRECTIONS = ['toward', 'away'] as const;
export const DISPLACEMENT_DIRECTIONS = [...VIEW_DIRECTIONS, ...WORLD_DIRECTIONS, ...REFERENCE_DIRECTIONS] as const;
export const DISPLACEMENT_FRAMES = ['view', 'world', 'reference'] as const;
export type DisplacementDirection = (typeof DISPLACEMENT_DIRECTIONS)[number];
export type DisplacementFrame = (typeof DISPLACEMENT_FRAMES)[number];

/**
 * S1.2.1 contract: what the user FORBADE in a targeted movement request, as hard restrictions (never preferences). Produced from the
 * brief by the API's clause-aware analyser (apps/api intent-safety.ts), enforced by the graph objective as an L2 restriction breach
 * (a candidate that violates one can never win; the baseline stays). Footprint-gap progress uses the same TARGET_PROGRESS_M as
 * `closer` / `farther` clauses.
 *  - noMove: the item keeps its pose (any translation or rotation beyond the locked-pose epsilon is a breach); with `turnOk` only a translation or an anchor change is.
 *  - notCloser / notFarther: the footprint gap to `referenceId` (default: the request's reference item) must not shrink / grow.
 *  - notDirection: no progress along that direction (view-frame directions need the request's view heading; without it they cannot be measured).
 */
export const PROHIBITION_KINDS = ['noMove', 'notCloser', 'notFarther', 'notDirection'] as const;
export type Prohibition =
  | { kind: 'noMove'; /** FIX-01 Part 6: the user asked for a TURN and to keep the item in place: only a translation (not a turn about its own centre) breaches. */ turnOk?: true }
  | { kind: 'notCloser' | 'notFarther'; referenceId?: string; /** FIX-01 Part 7: a wall opening (door / window) instead of an item; exclusive with `referenceId`. */ openingId?: string }
  | { kind: 'notDirection'; direction: (typeof DISPLACEMENT_DIRECTIONS)[number] };

/** The frame a direction lives in. */
export function frameOfDirection(direction: DisplacementDirection): DisplacementFrame {
  return (VIEW_DIRECTIONS as readonly string[]).includes(direction) ? 'view'
    : (WORLD_DIRECTIONS as readonly string[]).includes(direction) ? 'world' : 'reference';
}

/** The frame of a displacement clause: the stated one, else inferred from the direction; undefined without a direction. */
export function displacementFrame(d: { direction?: DisplacementDirection; frame?: DisplacementFrame }): DisplacementFrame | undefined {
  return d.frame ?? (d.direction ? frameOfDirection(d.direction) : undefined);
}

/**
 * Cross-field rules of one clause that a plain object schema cannot hold (a refined zod object cannot be extended for the provider
 * schema). Returns a short code, or undefined when the clause is consistent. Used by the tolerant parser (trimmed code SHAPE).
 */
export function destinationInconsistency(d: CanonicalDestination): string | undefined {
  // FIX-01 Part 7: near / closer / farther / beside name exactly ONE reference, an item or a wall opening (displacement checks its own below).
  if (d.kind === 'near' || d.kind === 'closer' || d.kind === 'farther' || d.kind === 'beside') {
    return (d.referenceId === undefined) === (d.openingId === undefined) ? 'REFERENCE_XOR_OPENING' : undefined;
  }
  if (d.kind === 'facing' || d.kind === 'in_front_of') return (d.referenceId === undefined) === (d.openingId === undefined) ? 'REFERENCE_XOR_OPENING' : undefined;
  if (d.kind === 'displacement' && d.referenceId !== undefined && d.openingId !== undefined) return 'REFERENCE_XOR_OPENING';
  if (d.kind !== 'displacement') return undefined;
  const hasAmount = d.amount !== undefined, hasDistance = d.distanceM !== undefined;
  if (hasAmount === hasDistance) return 'DISTANCE_XOR_AMOUNT';
  if (hasAmount && !d.direction) return 'AMOUNT_NEEDS_DIRECTION';
  if (d.frame && !d.direction) return 'FRAME_NEEDS_DIRECTION';
  if (!d.direction) return undefined;
  const frame = frameOfDirection(d.direction);
  if (d.frame && d.frame !== frame) return 'FRAME_DIRECTION_MISMATCH';
  const named = d.referenceId !== undefined || d.openingId !== undefined;
  if (frame === 'reference' && !named) return 'REFERENCE_NEEDS_REFERENCE';
  if (frame !== 'reference' && named) return 'FRAME_REFERENCE_MISMATCH';
  return undefined;
}

/** Explicit destinations. Relative distance uses horizontal footprint separation against the starting scene. */
function baseDestinationMembers(ref: z.ZodType<string>) {
  const distanceM = z.number().finite().min(0).max(100);
  const amount = z.enum(COMPARATIVE_AMOUNTS);
  return [
    z.object({ kind: z.literal('closer'), referenceId: ref, amount: amount.optional() }).strict(),
    z.object({ kind: z.literal('farther'), referenceId: ref, amount: amount.optional() }).strict(),
    z.object({ kind: z.literal('near'), referenceId: ref }).strict(),
    z.object({ kind: z.literal('distance'), referenceId: ref, distanceM }).strict(),
    z.object({ kind: z.literal('displacement'), distanceM: distanceM.positive().optional(),
      referenceId: ref.optional(), direction: z.enum(DISPLACEMENT_DIRECTIONS).optional(),
      frame: z.enum(DISPLACEMENT_FRAMES).optional(), amount: amount.optional() }).strict(),
    z.object({ kind: z.literal('between'), referenceId: ref, otherReferenceId: ref }).strict(),
  ] as const;
}

/**
 * FIX-01 Part 7: the CANONICAL near / closer / farther / beside / displacement members. Each names its reference EITHER as an item
 * (`referenceId`) or as a wall opening of the room (`openingId`, door or window); `destinationInconsistency` enforces "exactly one"
 * (a plain object member cannot, and a refined one cannot sit in a discriminated union). The A5 / plan schema never sees these.
 */
function openingCapableMembers(ref: z.ZodType<string>) {
  const distanceM = z.number().finite().min(0).max(100);
  const amount = z.enum(COMPARATIVE_AMOUNTS);
  const opening = ref.optional();
  return [
    z.object({ kind: z.literal('closer'), referenceId: ref.optional(), openingId: opening, amount: amount.optional() }).strict(),
    z.object({ kind: z.literal('farther'), referenceId: ref.optional(), openingId: opening, amount: amount.optional() }).strict(),
    z.object({ kind: z.literal('near'), referenceId: ref.optional(), openingId: opening }).strict(),
    z.object({ kind: z.literal('displacement'), distanceM: distanceM.positive().optional(),
      referenceId: ref.optional(), openingId: opening, direction: z.enum(DISPLACEMENT_DIRECTIONS).optional(),
      frame: z.enum(DISPLACEMENT_FRAMES).optional(), amount: amount.optional() }).strict(),
  ] as const;
}

/**
 * FIX-01 P1 / Part 5: the extra kinds of the CANONICAL (targeted) clause. They are NOT part of the A5 provider schema or the plan
 * schema (those use the default `makeDestinationSchema(ref)` and keep exactly the six kinds above). Every field a chat turn resolves
 * later is required here: `side` and `wallIndex` are concrete values, never "the better side" / "the nearest wall".
 *  - facing: rotate the target so its front (+Z local) faces the reference; position unchanged unless another clause moves it.
 *  - beside: `Relation.beside` semantics (see below), `side` required.
 *  - against_wall: `Relation.against` semantics (back flush to the wall, facing into the room), `wallIndex` required.
 *  - rotate: a RELATIVE turn about the item's own centre, degrees (positive = rotationY increases), finite, 1 <= |deg| < 360 (a full turn or a sub-degree turn is not a turn).
 */
function extraDestinationMembers(ref: z.ZodType<string>) {
  return [
    /** `openingId` (FIX-02): turn toward a wall opening's centre ("dışarıyı izleyeyim"); exactly one of referenceId / openingId. */
    z.object({ kind: z.literal('facing'), referenceId: ref.optional(), openingId: ref.optional() }).strict(),
    z.object({ kind: z.literal('beside'), referenceId: ref.optional(), openingId: ref.optional(), side: z.enum(['left', 'right', 'both']), gapM: z.number().finite().min(0).max(2).optional() }).strict(),
    z.object({ kind: z.literal('against_wall'), wallIndex: WallIndex }).strict(),
    /** FIX-01 Part 9: in the reference's front zone ("önüne"): an item (+Z local front) or a wall opening (inside the room, window: only items below the sill; a door: never). */
    z.object({ kind: z.literal('in_front_of'), referenceId: ref.optional(), openingId: ref.optional(), gapM: z.number().finite().min(0).max(3).optional() }).strict(),
    /** FIX-01 Part 9: flush in a convex room corner (polygon vertex `cornerIndex`, internal; the chat never states it: omitted = the nearest convex corner the item fits in, occupancy is checked by the executor's geometry). */
    z.object({ kind: z.literal('corner'), cornerIndex: z.number().int().min(0).max(199).optional() }).strict(),
    /** FIX-01 Part 9: opposite the reference ("karşısına"): on the far side of its front axis at viewing distance, facing it. */
    z.object({ kind: z.literal('opposite'), referenceId: ref }).strict(),
    /** FIX-02: "duvardan X cm ayır": the item moves X metres along its OWN front (+Z local), i.e. away from the wall behind it. Single-card path only (never a plan). */
    z.object({ kind: z.literal('away_from_wall'), distanceM: z.number().finite().positive().max(10) }).strict(),
    z.object({ kind: z.literal('rotate'), deg: z.number().finite().refine(v => Math.abs(v) >= 1 && Math.abs(v) < 360, 'ROTATE_RANGE') }).strict(),
  ] as const;
}

/** The default call is byte-for-byte the pre-Part-5 schema (A5 and the plan). `{ extended: true }` adds the canonical-only kinds. */
export function makeDestinationSchema(ref: z.ZodType<string>): z.ZodDiscriminatedUnion<ReturnType<typeof baseDestinationMembers>>;
export function makeDestinationSchema(ref: z.ZodType<string>, opts: { extended: true }): z.ZodDiscriminatedUnion<[ReturnType<typeof baseDestinationMembers>[3], ReturnType<typeof baseDestinationMembers>[5], ...ReturnType<typeof openingCapableMembers>, ...ReturnType<typeof extraDestinationMembers>]>;
export function makeDestinationSchema(ref: z.ZodType<string>, opts?: { extended?: boolean }): unknown {
  return opts?.extended
    ? z.discriminatedUnion('kind', [
      baseDestinationMembers(ref)[3], baseDestinationMembers(ref)[5], // distance, between: item references only
      ...openingCapableMembers(ref), ...extraDestinationMembers(ref)])
    : z.discriminatedUnion('kind', [...baseDestinationMembers(ref)]);
}

/** The A5 / plan / chat-slot clause vocabulary (unchanged): `SpatialDestination` stays exactly the six pre-Part-5 kinds. */
export const DestinationSchema = makeDestinationSchema(ItemId);
export type SpatialDestination = z.infer<typeof DestinationSchema>;
/**
 * The canonical / targeted clause vocabulary (what the targeted executor, the interaction context, the DTO and the input hash carry): the
 * plan kinds plus facing / beside / against_wall / rotate. A `SpatialDestination` is always a valid `CanonicalDestination`.
 */
export const CanonicalDestinationSchema = makeDestinationSchema(ItemId, { extended: true });
export type CanonicalDestination = z.infer<typeof CanonicalDestinationSchema>;

/** The kinds only the canonical vocabulary carries. */
export const EXTENDED_DESTINATION_KINDS = ['facing', 'beside', 'against_wall', 'rotate', 'in_front_of', 'corner', 'opposite', 'away_from_wall'] as const;
export type ExtendedDestination = Extract<CanonicalDestination, { kind: (typeof EXTENDED_DESTINATION_KINDS)[number] }>;
/** Default gap of a `beside` clause without `gapM`: the same default `Relation.beside` applies. */
export const BESIDE_DEFAULT_GAP_M = 0.15;
/** The gaps (m) a `beside` clause without `gapM` accepts and the generator tries, default first. */
export const BESIDE_GAPS_M: readonly number[] = [BESIDE_DEFAULT_GAP_M, 0.05, 0.3, 0.45];

const Target = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wall'), wallIndex: WallIndex }).strict(),
  z.object({ type: z.literal('item'), itemId: ItemId }).strict(),
  z.object({ type: z.literal('zone'), zoneId: ItemId }).strict(),
  z.object({ type: z.literal('opening'), openingId: ItemId }).strict(),
]);
const Relation = z
  .object({
    item: ItemId,
    against: z.object({ wallIndex: WallIndex }).strict().optional(),
    centeredOn: Target.optional(),
    facing: ItemId.optional(),
    /**
     * Place this item next to `itemId`, flush along the target's own width axis, `gapM` metres apart.
     *
     * Left/right convention (fixed, not model-defined): the side is seen by a viewer standing in
     * front of the target and looking at it, i.e. `right` is the viewer's right hand. The item's front
     * is +Z in its local frame (rotationY 0), local +X is the viewer's right, so `right` is the target's
     * local +X side and `left` its local -X side. In world XZ with rotationY = a, `right` is the
     * direction (cos a, -sin a). The occupant of a bed whose head is at the back wall sees the
     * opposite hand, so say "left/right as seen from the front of the item".
     */
    beside: z
      .object({
        itemId: ItemId,
        side: z
          .enum(['left', 'right'])
          .describe(
            "Seen by a viewer in front of the target looking at it (right = target's local +X, rotationY 0 gives world +X; rotationY PI/2 gives world -Z).",
          ),
        gapM: z.number().min(0).max(2).default(0.15),
      })
      .strict()
      .optional(),
    under: z.array(ItemId).min(1).max(12).optional(),
    onWindow: ItemId.optional(),
    /**
     * AI-07 E6c: where on the window's rail the curtain hangs (default `centre`). `start`/`end` put the curtain's edge at the
     * rail's start/end, so two curtains make a left/right pair. Internal: set by server code, never by a model schema.
     */
    onWindowAlign: z.enum(['centre', 'start', 'end']).optional(),
    above: ItemId.optional(),
    onSurface: ItemId.optional(),
    zone: ItemId.optional(),
    destination: z.array(CanonicalDestinationSchema).min(1).max(4).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (
      [r.beside, r.under, r.onWindow, r.above, r.onSurface].filter((v) => v !== undefined).length >
      1
    )
      ctx.addIssue({ code: 'custom', message: 'Conflicting positional operators.' });
    if (r.onWindowAlign !== undefined && r.onWindow === undefined)
      ctx.addIssue({ code: 'custom', message: 'onWindowAlign requires onWindow.' });
    if (
      r.against &&
      r.centeredOn?.type === 'wall' &&
      r.against.wallIndex !== r.centeredOn.wallIndex
    )
      ctx.addIssue({ code: 'custom', message: 'Conflicting walls.' });
    if (itemReferences(r).includes(r.item))
      ctx.addIssue({ code: 'custom', message: 'Self reference.' });
    for (const d of r.destination ?? []) {
      const problem = destinationInconsistency(d);
      if (problem) ctx.addIssue({ code: 'custom', message: `Inconsistent destination: ${problem}.` });
    }
  });

export const LayoutRelationsSchema = z
  .object({
    zones: z
      .array(
        z
          .object({
            id: ItemId,
            polygon: z
              .array(z.tuple([z.number().finite(), z.number().finite()]))
              .min(3)
              .max(16),
          })
          .strict(),
      )
      .max(12)
      .default([]),
    items: z.array(Relation).max(64),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [key, entries] of [
      ['zones', value.zones.map((v) => v.id)],
      ['items', value.items.map((v) => v.item)],
    ] as const)
      if (new Set(entries).size !== entries.length)
        ctx.addIssue({ code: 'custom', path: [key], message: 'Duplicate id.' });
    value.zones.forEach((zone, index) => {
      if (validatePolygon(zone.polygon).length)
        ctx.addIssue({ code: 'custom', path: ['zones', index], message: 'Invalid zone polygon.' });
    });
  });

export type LayoutRelation = z.infer<typeof Relation>;
export type LayoutRelations = z.infer<typeof LayoutRelationsSchema>;

export function dependenciesOf(r: LayoutRelation): string[] {
  return [
    ...new Set(
      [
        r.onSurface,
        r.above,
        r.beside?.itemId,
        ...(r.under ?? []),
        r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined,
      ].filter((id): id is string => id !== undefined),
    ),
  ];
}

export function itemReferences(
  r: Omit<LayoutRelation, 'beside'> & { beside?: { itemId: string } },
): string[] {
  return [
    r.onSurface,
    r.above,
    r.beside?.itemId,
    r.facing,
    ...(r.destination ?? []).flatMap(d => [('referenceId' in d ? d.referenceId : undefined), d.kind === 'between' ? d.otherReferenceId : undefined]),
    ...(r.under ?? []),
    r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined,
  ].filter((id): id is string => id !== undefined);
}

/** FIX-01 Part 7: the wall openings a relation's destination clauses name (never items). */
export function openingReferences(r: Pick<LayoutRelation, 'destination'>): string[] {
  return [...new Set((r.destination ?? []).flatMap((d) => ('openingId' in d && d.openingId !== undefined ? [d.openingId] : [])))];
}

/**
 * One failed cross reference. `itemId`/`requestIndex` identify the request whose relation caused it,
 * or are `null` for document-level problems that cannot be attributed to one request (for example a
 * wrong relation count or a zone outside the room).
 */
export interface LayoutRelationError {
  code: string;
  itemId: string | null;
  /** Index into `LayoutInput.requests`, or null when not attributable. */
  requestIndex: number | null;
  /** Index into `relations.items`, or null when not attributable. */
  relationIndex: number | null;
}

/** Codes only, sorted and unique; kept for callers that do not need attribution. */
export function validateLayoutRelations(input: LayoutInput, relations: LayoutRelations): string[] {
  return [...new Set(layoutRelationErrors(input, relations).map((e) => e.code))].sort();
}

/** Cross references require trusted room/catalogue context; no plan shorthand is expanded. */
export function layoutRelationErrors(
  input: LayoutInput,
  relations: LayoutRelations,
): LayoutRelationError[] {
  const errors: LayoutRelationError[] = [];
  const requestIndexes = new Map(input.requests.map((r, index) => [r.itemId, index]));
  let at: { itemId: string | null; requestIndex: number | null; relationIndex: number | null } = {
    itemId: null,
    requestIndex: null,
    relationIndex: null,
  };
  const report = (code: string) => errors.push({ code, ...at });
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  const existing = new Map(input.scene.items.map((i) => [i.id, i]));
  const zones = new Set(relations.zones.map((z) => z.id));
  const validWall = (index: number) => index < input.room.floorPolygon.length;
  if (relations.items.length !== requests.size) report('RELATION_COUNT');
  for (const zone of relations.zones)
    if (!footprintInsidePolygon(zone.polygon, input.room.floorPolygon)) report('ZONE_OUTSIDE');
  for (const [relationIndex, r] of relations.items.entries()) {
    const request = requests.get(r.item);
    at = { itemId: r.item, requestIndex: requestIndexes.get(r.item) ?? null, relationIndex };
    if (!request) {
      report('UNKNOWN_REQUEST');
      continue;
    }
    for (const id of itemReferences(r))
      if (!requests.has(id) && !existing.has(id)) report('UNKNOWN_ITEM');
    // FIX-01 Part 7: an opening reference is never an item (no UNKNOWN_ITEM); it must be a wall opening of the room.
    for (const id of openingReferences(r))
      if (!input.room.openings.some((o) => o.id === id && validWall(o.wallIndex))) report('UNKNOWN_OPENING');
    if (r.against && !validWall(r.against.wallIndex)) report('UNKNOWN_WALL');
    if (r.centeredOn?.type === 'wall' && !validWall(r.centeredOn.wallIndex)) report('UNKNOWN_WALL');
    if (r.zone && !zones.has(r.zone)) report('UNKNOWN_ZONE');
    if (r.centeredOn?.type === 'zone' && !zones.has(r.centeredOn.zoneId)) report('UNKNOWN_ZONE');
    if (r.centeredOn?.type === 'opening') {
      const { openingId } = r.centeredOn;
      if (!input.room.openings.some((o) => o.id === openingId && o.type === 'WINDOW' && validWall(o.wallIndex)))
        report('NO_WINDOW');
    }
    if (r.onWindow) {
      if (!input.room.openings.some((o) => o.id === r.onWindow && o.type === 'WINDOW'))
        report('NO_WINDOW');
      if (
        request.anchor !== 'WALL' ||
        input.products.get(request.productId)?.categorySlug !== 'perde'
      )
        report('WINDOW_ANCHOR');
    }
    if (r.onSurface) {
      if (request.anchor !== 'SURFACE') report('SURFACE_ANCHOR');
      const host = requests.get(r.onSurface) ?? existing.get(r.onSurface);
      const dims = host && input.products.get(host.productId);
      const guestDims = input.products.get(request.productId);
      const saved = existing.get(r.item);
      const compatibleSaved =
        saved?.productId === request.productId &&
        saved.parentItemId === r.onSurface &&
        existing.get(r.onSurface)?.productId === host?.productId;
      if (
        host &&
        dims &&
        (!['FLOOR', 'WALL'].includes(host.anchor) ||
          (!compatibleSaved &&
            (guestDims?.resolvedRecessDepth ? !dims.acceptsRecessed : !dims.carriesItems)))
      )
        report('NO_SUPPORT');
    } else if (request.anchor === 'SURFACE') report('NO_SUPPORT');
    if (r.above && request.anchor !== 'CEILING') report('CEILING_ANCHOR');
    const dims = input.products.get(request.productId);
    if (
      r.under &&
      dims &&
      (request.anchor !== 'FLOOR' || productKind(dims, request.anchor) !== 'rug')
    )
      report('RUG_REQUIRED');
  }
  return errors;
}
