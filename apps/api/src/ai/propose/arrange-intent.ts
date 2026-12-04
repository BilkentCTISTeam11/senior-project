import type { QualityMode } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { targetedMoveIds } from './targeted-move';

/**
 * AI-32 Phase 1 (design D3 section 4, minimal): the arrangement mode made explicit, built once per proposal right after the instances. In
 * Phase 1 only the functional quality gate reads it (scope, locked items, baseline); the existing route conditions are not refactored.
 *
 *   full       FULL_ROOM: the new instances are in scope, every working item stays fixed.
 *   place      PLACE_ONLY without move consent: only the new instances.
 *   rearrange  PLACE_ONLY + allowMoveManual without targets: every moved item and every new one.
 *   targeted   PLACE_ONLY + allowMoveManual with named items (`targetedMoveIds`): only those (and what rests on them).
 */
export type ArrangeMode = 'full' | 'place' | 'rearrange' | 'targeted';
export interface ArrangeIntent {
  mode: ArrangeMode;
  /** Ids the proposal may change: moved items and new instances (by request id). */
  scopeIds: ReadonlySet<string>;
  /** Working items outside the scope (fixed by this proposal). */
  lockedIds: ReadonlySet<string>;
  /** The scene before the proposal (`input.working`). */
  baseline: SceneDocument;
  /** targeted: the fixed item the movement is relative to. */
  referenceId?: string;
}

interface IntentInput {
  mode: 'FULL_ROOM' | 'PLACE_ONLY' | 'PICK_ONLY';
  allowMoveManual: boolean;
  working: SceneDocument;
  moveItemIds?: readonly string[];
  moveReferenceItemId?: string;
}

export function arrangeIntentOf(input: IntentInput, instances: readonly { requestId: string; moved?: PlacedItem }[]): ArrangeIntent {
  const rearrange = input.mode === 'PLACE_ONLY' && input.allowMoveManual;
  const targeted = rearrange ? targetedMoveIds(input.working.items, input.moveItemIds) : null;
  const mode: ArrangeMode = input.mode === 'FULL_ROOM' ? 'full' : targeted ? 'targeted' : rearrange ? 'rearrange' : 'place';
  const scopeIds = new Set(instances.filter((i) => (mode === 'full' || mode === 'place' ? !i.moved : true)).map((i) => i.requestId));
  const lockedIds = new Set(input.working.items.map((i) => i.id).filter((id) => !scopeIds.has(id)));
  return { mode, scopeIds, lockedIds, baseline: input.working, ...(mode === 'targeted' && input.moveReferenceItemId ? { referenceId: input.moveReferenceItemId } : {}) };
}

/** The gate's scope rule for an intent: a rearrange is judged like a full layout (absolute floor, at-input exemption). */
export const qualityModeOf = (intent: ArrangeIntent): QualityMode =>
  intent.mode === 'targeted' ? 'targeted' : intent.mode === 'place' ? 'place' : 'full';
