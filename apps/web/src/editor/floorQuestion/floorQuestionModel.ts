import { create } from 'zustand';
import {
  deriveKitchenArea,
  floorAnswerState,
  hasUserFloorZones,
  kitchenAnswerState,
  kitchenEvidence,
  kitchenStepOf,
  storedKitchenZone,
  visibleCapturedObjects,
  FLOORQ_KITCHEN_ZONE_ID,
  type FloorAnswerState,
  type KitchenAnswerState,
  type KitchenPiece,
  type KitchenSource,
  type KitchenStep,
} from '@keyif/scene-engine';
import type { DesignZone, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useFloorAreaMemory } from './floorMemory';

// The derived model and the shared UI state of "Zemin ne?", with no API import (the 2D plan reads it; its tests load no API client).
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

/**
 * One entry, shared by every host (the review sheet, the floor tab, the plan outline, the match counts): the derivation (polygon booleans
 * for every step) runs once per change of the room, the captured edits, the layer or the zones capability, compared by identity.
 */
let cache: { room: RoomDocument; capturedEdits: unknown; designZones: unknown; zonesEnabled: boolean; value: DerivedKitchen } | null = null;
export function cachedKitchenModel(room: RoomDocument, capturedEdits: SceneDocument['capturedEdits'], designZones: SceneDocument['designZones'], zonesEnabled: boolean): DerivedKitchen {
  if (cache && cache.room === room && cache.capturedEdits === capturedEdits && cache.designZones === designZones && cache.zonesEnabled === zonesEnabled) return cache.value;
  const value = deriveKitchenModel(room, { capturedEdits, designZones }, zonesEnabled);
  cache = { room, capturedEdits, designZones, zonesEnabled, value };
  return value;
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
  const derived = gate && room ? cachedKitchenModel(room, capturedEdits, designZones, zonesEnabled) : NONE;
  if (!gate || !floor) return HIDDEN;
  const state = floorAnswerState(floor, memory);
  const kitchen: KitchenModel = derived.kind === 'two' ? { ...derived, state: kitchenAnswerState(derived.zone?.finish, !!derived.zone, kitchenMemory) } : derived;
  const open = state.kind === 'open' || (kitchen.kind === 'two' && !kitchen.readOnly && kitchen.state.kind === 'open') ? 1 : 0;
  return { shown: true, state, kitchen, open };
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
