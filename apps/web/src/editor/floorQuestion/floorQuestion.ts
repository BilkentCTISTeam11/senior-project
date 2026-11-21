import { floorAnswerMember, floorAnswerState, type FloorAnswerState, type FloorProductType } from '@keyif/scene-engine';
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

export interface FloorQuestionModel {
  shown: boolean;
  state: FloorAnswerState;
  /** 1 while the question still waits for an answer (`counts.floor`). */
  open: number;
}

const HIDDEN: FloorQuestionModel = { shown: false, state: { kind: 'open' }, open: 0 };

/** The derived model of the whole-floor question, from the scene and the per-design memory. */
export function useFloorQuestion(): FloorQuestionModel {
  const room = useEditorStore((s) => s.room);
  const floor = useEditorStore((s) => s.scene?.floor);
  const readOnly = useEditorStore((s) => s.readOnly);
  const designId = useEditorStore((s) => s.designId);
  const memory = useFloorAreaMemory(designId, 'floor');
  if (!floorQuestionEnabled() || !room || room.source !== 'CAPTURE' || !floor || readOnly || !designId) return HIDDEN;
  const state = floorAnswerState(floor, memory);
  return { shown: true, state, open: state.kind === 'open' ? 1 : 0 };
}

export type FloorAnswerOutcome =
  | { status: 'applied'; product: EditorProduct | null }
  | { status: 'unchanged' }
  | { status: 'own' }
  | { status: 'none' };

/**
 * Answers the whole floor with `type`: fetches the member when the editor does not have it yet (a failed fetch writes the member's key alone),
 * applies it in ONE commit (`applyFloorAnswer`) and records the answer in the memory (also when nothing changed: Parke on the default).
 */
export async function answerFloor(type: FloorProductType, force = false): Promise<FloorAnswerOutcome> {
  const member = floorAnswerMember(type);
  let product: EditorProduct | null = useEditorStore.getState().products[member.productId] ?? null;
  if (!product) {
    try {
      const fetched = await fetchProductsBatch([member.productId]);
      product = fetched.find((p) => p.id === member.productId) ?? null;
    } catch {
      product = null;
    }
  }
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
