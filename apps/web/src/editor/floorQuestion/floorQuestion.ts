import { useMemo } from 'react';
import { create } from 'zustand';
import {
  addZone,
  deriveKitchenArea,
  floorAnswerMember,
  floorAnswerRef,
  floorAnswerState,
  floorIsDefaultLike,
  hasUserFloorZones,
  kitchenAnswerState,
  kitchenEvidence,
  kitchenFloorZone,
  kitchenStepOf,
  sameFloorProduct,
  sameFloorRef,
  snapDesignZones,
  storedKitchenZone,
  visibleCapturedObjects,
  FLOORQ_KITCHEN_ZONE_ID,
  type FloorAnswerState,
  type FloorProductType,
  type KitchenAnswerMemory,
  type KitchenAnswerState,
  type KitchenPiece,
  type KitchenSource,
  type KitchenStep,
} from '@keyif/scene-engine';
import type { DesignZone, MaterialRef, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { useFloorAreaMemory, useFloorMemory } from './floorMemory';

/**
 * M9-9 9c (spec §2): "Zemin ne?" for the whole floor. One gate for both hosts (the review sheet and the floor tab): its own build flag
 * `VITE_FLOOR_QUESTION=1`, a scanned room, a loaded scene, not read-only (the share view never asks).
 */
export function floorQuestionEnabled(flag: unknown = import.meta.env.VITE_FLOOR_QUESTION): boolean {
  return flag === '1';
}

type FloorZone = Extract<DesignZone, { kind: 'FLOOR_ZONE' }>;

/**
 * 9d (spec §3): the kitchen of an open-plan room.
 * - `none`: one area (no evidence, a kitchen room, the user's own floor zones, a refused piece).
 * - `hint`: two areas would apply, but zones are off in this environment and nothing is stored ("Mutfak için ayrı zemin bu ortamda seçilemiyor.").
 * - `two`: the salon and the kitchen are asked separately. `zone` is the stored `floorq-kitchen` zone (it wins over any derivation); `piece` is
 *   the area as stored or as proposed. `readOnly`: a stored zone while zones are off (only "Tek zemin yap", a removal, is offered).
 */
export type KitchenModel =
  | { kind: 'none'; kitchenRoom: boolean }
  | { kind: 'hint' }
  | {
      kind: 'two';
      zone: FloorZone | undefined;
      piece: Pick<KitchenPiece, 'polygon' | 'holes'>;
      source: KitchenSource | 'STORED';
      steps: KitchenStep[];
      /** The stepper's current step; null hides the stepper (hand-edited zone, room zone, nothing adjustable). */
      stepIndex: number | null;
      readOnly: boolean;
      state: KitchenAnswerState;
    };

export interface FloorQuestionModel {
  shown: boolean;
  state: FloorAnswerState;
  kitchen: KitchenModel;
  /** 1 while any area still waits for an answer (`counts.floor`, spec §2: 0 or 1). */
  open: number;
}

const NONE: KitchenModel = { kind: 'none', kitchenRoom: false };
const HIDDEN: FloorQuestionModel = { shown: false, state: { kind: 'open' }, kitchen: NONE, open: 0 };

export type DerivedKitchen = Exclude<KitchenModel, { kind: 'two' }> | Omit<Extract<KitchenModel, { kind: 'two' }>, 'state'>;

/** The pure part of the kitchen model (the hook memoises it on the room, the captured edits, the layer and the zones capability). */
export function deriveKitchenModel(room: RoomDocument, scene: Pick<SceneDocument, 'capturedEdits' | 'designZones'>, zonesEnabled: boolean): DerivedKitchen {
  const stored = storedKitchenZone(scene);
  const layer = { designZones: (scene.designZones ?? []).filter((z) => z.id !== FLOORQ_KITCHEN_ZONE_ID) };
  const evidence = () => kitchenEvidence(room, visibleCapturedObjects(room, scene));
  if (stored) {
    // R3: the stored zone IS the kitchen. The candidates are recomputed only to place the stepper (§3.3).
    const area = deriveKitchenArea(room, evidence(), layer);
    const steps = area.ok && area.source !== 'ROOM_ZONE' ? area.steps : [];
    return {
      kind: 'two', zone: stored, piece: { polygon: stored.polygon, holes: stored.holes ?? [] }, source: 'STORED', steps,
      stepIndex: steps.length ? kitchenStepOf(stored, steps) : null, readOnly: !zonesEnabled,
    };
  }
  if (hasUserFloorZones(scene)) return NONE;
  const area = deriveKitchenArea(room, evidence(), layer);
  if (!area.ok) return { kind: 'none', kitchenRoom: area.reason === 'KITCHEN_ROOM' };
  if (!zonesEnabled) return { kind: 'hint' };
  return { kind: 'two', zone: undefined, piece: area.piece, source: area.source, steps: area.steps, stepIndex: area.stepIndex, readOnly: false };
}

/** The derived model of the floor question (both areas), from the scene and the per-design memory. */
export function useFloorQuestion(): FloorQuestionModel {
  const room = useEditorStore((s) => s.room);
  const floor = useEditorStore((s) => s.scene?.floor);
  const capturedEdits = useEditorStore((s) => s.scene?.capturedEdits);
  const designZones = useEditorStore((s) => s.scene?.designZones);
  const zonesEnabled = useEditorStore((s) => s.designZonesEnabled);
  const readOnly = useEditorStore((s) => s.readOnly);
  const designId = useEditorStore((s) => s.designId);
  const memory = useFloorAreaMemory(designId, 'floor');
  const kitchenMemory = useFloorAreaMemory(designId, 'kitchen');
  const gate = floorQuestionEnabled() && !!room && room.source === 'CAPTURE' && !!floor && !readOnly && !!designId;
  const derived = useMemo<DerivedKitchen>(
    () => (gate && room ? deriveKitchenModel(room, { capturedEdits, designZones }, zonesEnabled) : NONE),
    [gate, room, capturedEdits, designZones, zonesEnabled],
  );
  if (!gate || !floor) return HIDDEN;
  const state = floorAnswerState(floor, memory);
  const kitchen: KitchenModel = derived.kind === 'two' ? { ...derived, state: kitchenAnswerState(derived.zone?.finish, !!derived.zone, kitchenMemory) } : derived;
  const open = state.kind === 'open' || (kitchen.kind === 'two' && !kitchen.readOnly && kitchen.state.kind === 'open') ? 1 : 0;
  return { shown: true, state, kitchen, open };
}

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
export function setKitchenRef(ref: MaterialRef, piece: Pick<KitchenPiece, 'polygon' | 'holes'>, answered?: FloorProductType): Exclude<KitchenOutcome, { status: 'applied' }> | { status: 'applied' } {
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
  const zone: FloorZone = stored ? { ...stored, finish: { ...ref } } : kitchenFloorZone(piece, ref);
  const written = writeKitchenZone(zone);
  if (written.status === 'applied' && answered) rememberKitchen({ kind: 'answered', type: answered });
  return written;
}

/** The kitchen's answer: the type's member as the zone's finish (or nothing, when the salon already holds it). */
export async function answerKitchen(type: FloorProductType, piece: Pick<KitchenPiece, 'polygon' | 'holes'>): Promise<KitchenOutcome> {
  const product = await memberProduct(type);
  const usable = memberUsable(type, product);
  const ref = floorAnswerRef(type, usable);
  // The product joins the editor before the commit, so the zone is priced and drawn at once (an unused product entry is harmless, as after a picker pick).
  if (usable) useEditorStore.getState().addProducts([product]);
  const r = setKitchenRef(ref, piece, type);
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

// ───────────────────────────── shared UI state ─────────────────────────────

interface FloorQuestionUi {
  /** "Diğer" of the kitchen row: the floor tab's picker writes the kitchen zone until the user goes back to the salon. */
  pickArea: 'floor' | 'kitchen';
  setPickArea: (area: 'floor' | 'kitchen') => void;
  /** Kitchen rows on screen: the plan outlines the kitchen area while one is (the user is choosing). */
  choosing: number;
  mountKitchenRow: () => () => void;
}

export const useFloorQuestionUi = create<FloorQuestionUi>((set) => ({
  pickArea: 'floor',
  setPickArea: (pickArea) => set({ pickArea }),
  choosing: 0,
  mountKitchenRow: () => {
    set((s) => ({ choosing: s.choosing + 1 }));
    return () => set((s) => ({ choosing: Math.max(0, s.choosing - 1) }));
  },
}));
