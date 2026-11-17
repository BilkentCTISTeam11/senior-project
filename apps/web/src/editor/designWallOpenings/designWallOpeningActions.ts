import type { TFunction } from 'i18next';
import {
  addDesignWallOpening,
  effectiveRoom,
  openingOfRail,
  removeDesignWallOpening,
  type AddDesignWallOpeningResult,
  type DesignWallOpeningInput,
  type DesignWallOpeningIssue,
} from '@keyif/scene-engine';
import { layerIssueText } from '../designZones/zoneText';
import { SUPPORTED_SCENE_CAPABILITIES } from '../editor.api';
import { curtainsOnRail, useEditorStore } from '../editor.store';
import { sharedWallIdsOf } from './sharedWallIds';

/**
 * LV-8f-4: the store wrapper of the designed wall opening (a frame-only window or balcony door that exists in ONE design). M9 composes
 * `addDesignWallOpening` + `hangMatchedCurtain` purely and commits once itself; these two commands are for UI that is not M9 (the "Kapı & pencere" list).
 * Every write is ONE `commit()` = one undo step; the room document is never written.
 */
const ed = () => useEditorStore.getState();

/** The text M9 shows when a designed opening cannot be added (TR; the key is `editor.designWallOpenings.unavailable`). */
export const DESIGN_WALL_OPENINGS_UNAVAILABLE_TEXT = 'Perdeyi yerleştirmek için bu duvara pencere eklemen gerekiyor.';

/**
 * Whether a designed wall opening may be ADDED here: the API reports `features.designWallOpenings` for this design AND this build declares the
 * capability (`VITE_DECLARE_DESIGN_WALL_OPENINGS=0` withdraws it). False: M9 keeps its honest fallback text. Deleting one never needs this.
 */
export function designWallOpeningsAvailable(
  enabled: boolean = ed().designWallOpeningsEnabled,
  declared: boolean = SUPPORTED_SCENE_CAPABILITIES.includes('design-wall-openings-v1'),
): boolean {
  return enabled && declared;
}

export type AddDesignedOpeningResult = AddDesignWallOpeningResult | { ok: false; issue: { code: 'UNAVAILABLE' } };

/** Adds the opening to the current design in one undo step; refused with a code (nothing changes). Shared walls come from the room's home when the editor has it. */
export function addDesignedOpening(input: DesignWallOpeningInput): AddDesignedOpeningResult {
  const { room, scene, readOnly, roomId } = ed();
  if (!room || !scene || readOnly || !designWallOpeningsAvailable()) return { ok: false, issue: { code: 'UNAVAILABLE' } };
  const sharedWallIds = sharedWallIdsOf(roomId, room);
  const result = addDesignWallOpening(room, scene, input, sharedWallIds ? { sharedWallIds } : {});
  if (result.ok) ed().commit(() => result.scene);
  return result;
}

/** The curtain rails that belong to the designed opening `openingId` (it is the opening they hang over, `openingOfRail`), by id. */
export function railsOwnedBy(openingId: string): string[] {
  const { room, scene } = ed();
  if (!room || !scene) return [];
  const eff = effectiveRoom(room, scene);
  return (scene.curtainRails ?? []).filter((r) => openingOfRail(r, eff.openings)?.id === openingId).map((r) => r.id);
}

/**
 * Deletes the designed opening (its zone and its look) and the rails whose owner it was, and the curtains hanging on those rails, in ONE commit. Never gated by `designWallOpeningsAvailable()`: removal-only edits are always allowed (the API accepts them with the flag off).
 */
export function deleteDesignedOpening(openingId: string): boolean {
  const { room, scene, readOnly } = ed();
  if (!room || !scene || readOnly) return false;
  const owned = new Set(railsOwnedBy(openingId));
  const removed = removeDesignWallOpening(scene, openingId);
  if (removed === scene) return false;
  // B1: the curtains on a removed rail go with it in the same undo step (as `removeCurtainRail`), else CURTAIN_NOT_ON_RAIL would block every later save.
  const { products, selectedId } = ed();
  const hanging = new Set([...owned].flatMap((railId) => curtainsOnRail(scene, room, products, railId)));
  const items = hanging.size ? removed.items.filter((i) => !hanging.has(i.id)) : removed.items;
  const next = owned.size ? { ...removed, items, curtainRails: (removed.curtainRails ?? []).filter((r) => !owned.has(r.id)) } : removed;
  ed().commit(() => next);
  if (selectedId !== null && hanging.has(selectedId)) useEditorStore.setState({ selectedId: null, selectedCompositionId: null });
  return true;
}

/** A plain-language refusal text (TR/EN by the active language) for `addDesignedOpening`'s issue; layer codes without their own text use the layer issue text. */
export function designWallOpeningRefusalText(t: TFunction, issue: DesignWallOpeningIssue | { code: 'UNAVAILABLE' }): string {
  if (issue.code === 'UNAVAILABLE') return t('editor.designWallOpenings.unavailable');
  const details = 'details' in issue ? issue.details : undefined;
  return t(`editor.designWallOpenings.refusal.${issue.code}`, { defaultValue: layerIssueText(t, issue.code, details, issue.code) });
}
