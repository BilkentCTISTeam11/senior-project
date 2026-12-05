import type { PlacementIssue, ValidationResult } from '@keyif/scene-engine';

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
