/**
 * Self-contained (scene-engine only) so the solver worker can load it from `dist` and from source alike. The approve-time re-verification
 * of one materialized candidate: the relation graph is rebuilt exactly as the engine pipeline builds it (no model relations; scope and locked
 * set from the constraints), then `verifyCandidate` runs. Input and output are plain structured-clone data (the verification brand is used
 * inside this call; a caller sees only the summary).
 */
import { buildRelationGraph, DEFAULT_GRAPH_OPTIONS, verifyCandidate, type CandidateConstraints, type ProductDims, type RelationGraph } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

export interface VerifyTaskInput {
  room: RoomDocument; roomId: string; products: ReadonlyMap<string, ProductDims>; baseline: SceneDocument; constraints: CandidateConstraints;
  candidate: { id: string; scene: SceneDocument; baseRevision: string };
}
/**
 * The verification policy of the dev alternatives routes. The SERVER sets it (generation and approve); a client can never choose it. Keeping
 * generation and approve on the same policy is what makes the stored `verificationHash` reproducible at approve time.
 */
export const LAYOUT_ALTERNATIVES_POLICY = 's4.5' as const;
export interface VerifyTaskResult {
  verified: boolean; sceneHash: string; verificationHash: string; constraintsHash: string; failed: string[]; unmeasurable: string[];
  /** s4.5 hard-check status; `verified` additionally requires the advisory no-regression check. Approve needs `verified && hardStatus === 'pass'`. */
  hardStatus: 'pass' | 'fail' | 'uncertain' | 'contradictory';
  contradictions: { itemId: string; regionId: string }[];
  /** Counts only (bounded): the advisory no-regression summary. */
  advisory: { status: 'pass' | 'fail'; preexisting: number; resolved: number; introduced: number; worsened: number; unmeasured: number };
}

/** The relation graph exactly as the engine pipeline builds it. */
export function layoutGraphOf(scene: SceneDocument, products: ReadonlyMap<string, ProductDims>, constraints: CandidateConstraints): RelationGraph {
  return buildRelationGraph({
    entities: scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}),
      ...(i.config ? { config: i.config } : {}), ...(i.params ? { params: i.params } : {}) })),
    products, baseline: scene, relations: [],
    intent: { mode: 'rearrange', scopeIds: new Set(constraints.movementScopeIds), lockedIds: new Set(constraints.protectedObjectIds) }, options: DEFAULT_GRAPH_OPTIONS,
  });
}

export function runVerifyTask(input: VerifyTaskInput): VerifyTaskResult {
  const graph = layoutGraphOf(input.baseline, input.products, input.constraints);
  const r = verifyCandidate({ room: input.room, roomId: input.roomId, products: input.products, graph, constraints: input.constraints, baseline: input.baseline, mode: 'absolute', policy: LAYOUT_ALTERNATIVES_POLICY, candidate: input.candidate });
  const adv = r.advisory;
  return {
    verified: r.verified, sceneHash: r.sceneHash, verificationHash: r.verificationHash, constraintsHash: r.constraintsHash, failed: [...r.failed], unmeasurable: [...r.unmeasurable],
    // fail closed: a report without a hard block (should not happen under s4.5) is never a pass
    hardStatus: r.hard?.status ?? 'uncertain', contradictions: (r.contradictions ?? []).map((c) => ({ itemId: c.itemId, regionId: c.regionId })),
    advisory: adv ? { status: adv.status, preexisting: adv.preexisting.length, resolved: adv.resolved.length, introduced: adv.introduced.length, worsened: adv.worsened.length, unmeasured: adv.unmeasured.length }
      : { status: 'fail', preexisting: 0, resolved: 0, introduced: 0, worsened: 0, unmeasured: 0 },
  };
}
