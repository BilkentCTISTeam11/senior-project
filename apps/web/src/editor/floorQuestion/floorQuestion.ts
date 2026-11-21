import {
  addZone,
  floorAnswerMember,
  floorAnswerRef,
  floorIsDefaultLike,
  kitchenFloorZone,
  sameFloorProduct,
  sameFloorRef,
  snapDesignZones,
  storedKitchenZone,
  FLOORQ_KITCHEN_ZONE_ID,
  type FloorProductType,
  type KitchenAnswerMemory,
  type KitchenPiece,
  type KitchenStep,
} from '@keyif/scene-engine';
import type { DesignZone, MaterialRef } from '@keyif/scene-schema';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { useFloorMemory } from './floorMemory';

// The model and the UI state live in `floorQuestionModel.ts` (no API import); re-exported so the hosts keep one import path.
export { deriveKitchenModel, floorQuestionEnabled, useFloorQuestion, useFloorQuestionUi, type DerivedKitchen, type FloorQuestionModel, type KitchenModel } from './floorQuestionModel';

type FloorZone = Extract<DesignZone, { kind: 'FLOOR_ZONE' }>;

export type FloorAnswerOutcome =
  | { status: 'applied'; product: EditorProduct | null }
  | { status: 'unchanged' }
  | { status: 'own' }
  | { status: 'none' };

/** The member's product: the editor's copy, else one batch fetch (a failed fetch is no product: the member's key alone is written). */
async function memberProduct(type: FloorProductType): Promise<EditorProduct | null> {
  const member = floorAnswerMember(type);
  const known = useEditorStore.getState().products[member.productId];
  if (known) return known;
  try {
    const fetched = await fetchProductsBatch([member.productId]);
    return fetched.find((p) => p.id === member.productId) ?? null;
  } catch {
    return null;
  }
}

/** Usable as in `usableSurfaceDefault` (spec §4.2): the member itself, available, a surface with a FLOOR target. */
export const memberUsable = (type: FloorProductType, product: EditorProduct | null): product is EditorProduct =>
  !!product && product.id === floorAnswerMember(type).productId && product.available !== false && product.kind === 'SURFACE' && !!product.surface?.targets.includes('FLOOR');

/**
 * Answers the whole floor with `type`: fetches the member when the editor does not have it yet (a failed fetch writes the member's key alone),
 * applies it in ONE commit (`applyFloorAnswer`) and records the answer in the memory (also when nothing changed: Parke on the default).
 */
export async function answerFloor(type: FloorProductType, force = false): Promise<FloorAnswerOutcome> {
  const member = floorAnswerMember(type);
  const product = await memberProduct(type);
  const state = useEditorStore.getState();
  const designId = state.designId;
  // The store's read-only / AI-lock guard answers `{ status: 'none' }`.
  const result = state.applyFloorAnswer({ type, product, force }) ?? { status: 'none' as const };
  if (designId && (result.status === 'applied' || result.status === 'unchanged')) useFloorMemory.getState().set(designId, 'floor', { kind: 'answered', type });
  if (result.status === 'applied') return { status: 'applied', product: result.ref?.productId ? (useEditorStore.getState().products[member.productId] ?? null) : null };
  return { status: result.status };
}

/** "Böyle kalsın": the question stops asking for this design on this device. No scene change. */
export function keepFloor(): void {
  const designId = useEditorStore.getState().designId;
  if (designId) useFloorMemory.getState().set(designId, 'floor', { kind: 'kept' });
}

// ───────────────────────────── 9d: the kitchen ─────────────────────────────

export type KitchenWrite = { status: 'applied' | 'unchanged' | 'none' } | { status: 'blocked'; code: string };

/**
 * Writes (or with null removes) the `floorq-kitchen` zone in ONE commit of the editor store; `amendLast` joins the last history entry instead
 * (§3.3: a step while the answer's result line is live). The layer's own rules run first (`addZone` on the raw room): a zone they refuse, or
 * one that would carry any BLOCK (overlap, spans levels, over a podium), writes nothing and the row says why (§3.4). The layer is snapped
 * to 1 cm as the save does. Removal is always allowed (the API accepts it with the zones flag off).
 */
export function writeKitchenZone(zone: FloorZone | null, options: { amendLast?: boolean } = {}): KitchenWrite {
  const state = useEditorStore.getState();
  const { room, scene } = state;
  if (!room || !scene || state.readOnly) return { status: 'none' };
  const zones = scene.designZones ?? [];
  const others = zones.filter((z) => z.id !== FLOORQ_KITCHEN_ZONE_ID);
  let next: DesignZone[];
  if (zone) {
    const r = addZone(room, others, zone);
    const block = r.issues.find((i) => i.severity === 'BLOCK');
    if (!r.ok || block) return { status: 'blocked', code: (block ?? r.issues[0])?.code ?? 'DESIGN_ZONE_GEOMETRY' };
    next = zones.some((z) => z.id === FLOORQ_KITCHEN_ZONE_ID) ? zones.map((z) => (z.id === FLOORQ_KITCHEN_ZONE_ID ? zone : z)) : [...zones, zone];
  } else next = others;
  const snapped = (snapDesignZones(next, room.floorPolygon, room.walls) ?? []) as DesignZone[];
  if (JSON.stringify(snapped) === JSON.stringify(zones)) return { status: 'unchanged' };
  const before = scene;
  state.commit((s) => {
    if (snapped.length) return { ...s, designZones: snapped };
    const { designZones: _removed, ...rest } = s;
    return rest as typeof s;
  }, options);
  // `commit` is silent on a refusal (read-only, the AI lock, a run lock): success is the scene changing.
  return useEditorStore.getState().scene !== before ? { status: 'applied' } : { status: 'none' };
}

export type KitchenOutcome =
  | { status: 'applied'; product: EditorProduct | null }
  | { status: 'unchanged' }
  | { status: 'same' }
  | { status: 'blocked'; code: string }
  | { status: 'none' };

function rememberKitchen(memory: Exclude<KitchenAnswerMemory, null>): void {
  const designId = useEditorStore.getState().designId;
  if (designId) useFloorMemory.getState().set(designId, 'kitchen', memory);
}

/**
 * Writes `ref` as the kitchen's floor (§3.2): when it is the salon's own product nothing is stored (an existing zone is removed) and the kitchen
 * reads `same`; else the stored zone keeps its polygon and takes the finish, or the proposed `piece` becomes the zone. One commit.
 */
export function setKitchenRef(ref: MaterialRef, piece: Pick<KitchenPiece, 'polygon' | 'holes'>, answered?: FloorProductType, zoneName?: string): Exclude<KitchenOutcome, { status: 'applied' }> | { status: 'applied' } {
  const scene = useEditorStore.getState().scene;
  if (!scene) return { status: 'none' };
  const stored = storedKitchenZone(scene);
  if (sameFloorProduct(ref, scene.floor) || (answered === 'PARQUET' && ref.productId === undefined && floorIsDefaultLike(scene.floor))) {
    const removed: KitchenWrite = stored ? writeKitchenZone(null) : { status: 'unchanged' };
    if (removed.status === 'none' || removed.status === 'blocked') return removed;
    rememberKitchen({ kind: 'same' });
    return { status: 'same' };
  }
  if (stored?.finish && sameFloorRef(stored.finish, ref)) {
    if (answered) rememberKitchen({ kind: 'answered', type: answered });
    return { status: 'unchanged' };
  }
  const zone: FloorZone = stored ? { ...stored, finish: { ...ref } } : kitchenFloorZone(piece, ref, zoneName);
  const written = writeKitchenZone(zone);
  if (written.status === 'applied' && answered) rememberKitchen({ kind: 'answered', type: answered });
  return written;
}

/** The kitchen's answer: the type's member as the zone's finish (or nothing, when the salon already holds it). */
export async function answerKitchen(type: FloorProductType, piece: Pick<KitchenPiece, 'polygon' | 'holes'>, zoneName?: string): Promise<KitchenOutcome> {
  const product = await memberProduct(type);
  const usable = memberUsable(type, product);
  const ref = floorAnswerRef(type, usable);
  // The product joins the editor before the commit, so the zone is priced and drawn at once (an unused product entry is harmless, as after a picker pick).
  if (usable) useEditorStore.getState().addProducts([product]);
  const r = setKitchenRef(ref, piece, type, zoneName);
  return r.status === 'applied' ? { status: 'applied', product: usable ? product : null } : r;
}

/** "Salonla aynı" and "Tek zemin yap": no kitchen zone (removed in one commit when one is stored), the kitchen follows the salon. */
export function kitchenSameAsSalon(): KitchenWrite {
  const scene = useEditorStore.getState().scene;
  const r: KitchenWrite = scene && storedKitchenZone(scene) ? writeKitchenZone(null) : { status: 'unchanged' };
  if (r.status === 'applied' || r.status === 'unchanged') rememberKitchen({ kind: 'same' });
  return r;
}

/** "Böyle kalsın" for the kitchen. No scene change. */
export function keepKitchen(): void {
  rememberKitchen({ kind: 'kept' });
}

/** One stepper step: the stored zone takes the step's polygon (same finish). `amend` joins the answer's history entry. */
export function stepKitchen(step: KitchenStep, amend: boolean): KitchenWrite {
  const scene = useEditorStore.getState().scene;
  const stored = scene ? storedKitchenZone(scene) : undefined;
  if (!stored || !step.piece) return { status: 'none' };
  const { holes: _holes, ...rest } = stored;
  const zone = { ...rest, polygon: step.piece.polygon.map(([x, z]) => [x, z]), ...(step.piece.holes.length ? { holes: step.piece.holes } : {}) } as FloorZone;
  return writeKitchenZone(zone, { amendLast: amend });
}

