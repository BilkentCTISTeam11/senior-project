import type { DesignBakeRecord } from './bake.api';

/** Minimal identity contract for isolated R3F tests that do not load actual lightmap files. */
export function appliedTestBake(id = 'test-binding') {
  return { lightmapApplied: true, signaturePending: false, activeBake: { id } as DesignBakeRecord, appliedBakeId: id };
}
