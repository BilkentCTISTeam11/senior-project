import { appendLayoutVolumeIssues, isUnsafeLayoutIssue, type PlacementIssue, type ProductDims, type ValidationResult } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

/**
 * The final save gate of a proposal scene (S1 hard check): zero BLOCK issues and zero unreachable openings. Shared by the proposal
 * pipeline and the S2.2 plan executor so both refuse exactly the same scenes. The unpriced-item check stays in the pipeline.
 */
export interface SaveGateInput {
  validation: ValidationResult;
  unreachableOpeningIds: readonly string[];
}

export interface SaveGateResult {
  passed: boolean;
  blockCodes: string[];
  blocks: PlacementIssue[];
  unreachableOpeningIds: string[];
}

export function finalSaveGate(g: SaveGateInput): SaveGateResult {
  const blocks = g.validation.issues.filter(issue => issue.severity === 'BLOCK');
  const unreachableOpeningIds = [...g.unreachableOpeningIds];
  return {
    passed: blocks.length === 0 && unreachableOpeningIds.length === 0,
    blockCodes: [...new Set(blocks.map(issue => issue.code as string))],
    blocks,
    unreachableOpeningIds,
  };
}

/**
 * S2.3 A2: the physical-safety gate of a plan result = `finalSaveGate` AND no issue the shared solver policy treats as unsafe
 * (`isUnsafeLayoutIssue`: BLOCK plus warnings such as ITEM_OVERLAP), after the same cross-anchor volume supplement the solver applies
 * (`appendLayoutVolumeIssues`). Inherited issues count: a scene with a fixed overlap is not collision-free. `finalSaveGate` and the S1
 * pipeline are unchanged.
 */
export function finalPhysicalSafetyGate(
  g: SaveGateInput & { scene: SceneDocument; room: RoomDocument; products: ReadonlyMap<string, ProductDims> },
): SaveGateResult & { unsafeWarnings: PlacementIssue[] } {
  const base = finalSaveGate(g);
  const unsafe = g.validation.issues.filter(isUnsafeLayoutIssue);
  appendLayoutVolumeIssues(g.scene, g.products, g.room.floorPolygon, unsafe);
  const unsafeWarnings = unsafe.filter(issue => !base.blocks.includes(issue));
  return { ...base, passed: base.passed && unsafeWarnings.length === 0, unsafeWarnings };
}
