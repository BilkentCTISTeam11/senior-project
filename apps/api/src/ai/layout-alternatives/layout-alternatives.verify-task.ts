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
export interface VerifyTaskResult { verified: boolean; sceneHash: string; verificationHash: string; constraintsHash: string; failed: string[]; unmeasurable: string[] }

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
  const r = verifyCandidate({ room: input.room, roomId: input.roomId, products: input.products, graph, constraints: input.constraints, baseline: input.baseline, mode: 'absolute', candidate: input.candidate });
  return { verified: r.verified, sceneHash: r.sceneHash, verificationHash: r.verificationHash, constraintsHash: r.constraintsHash, failed: [...r.failed], unmeasurable: [...r.unmeasurable] };
}
