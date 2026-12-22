import type { SpatialDestination } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';

/*
 * S3.1: a PRIOR POSE is where an item stood at a known earlier moment, resolved from TRUSTED server state, never from numbers a client or
 * a model sends. Today the only source is the saved scene at the plan's base version ('saved_scene'). The type reserves 'applied_history'
 * (a later "put it back where it was" would read the pose from the last applied operation); it is NOT produced anywhere yet.
 *
 * POSITION EXCHANGE ("swap the table and the armchair"). One typed destination clause, `original_pose_of { referenceId }`: the action's
 * subject ends with its centre on the saved pose of `referenceId`. A swap is two actions, each `original_pose_of` the other, jointWith
 * each other. The server LOWERS the clause (from the saved scene, in `buildServerPlan`) to the engine clause that already means exactly
 * that: a reference-frame displacement `toward` the reference's START by the exact centre distance. Because the engine measures that
 * clause against the ORIGINAL baseline, candidate generation (`destinationOffsets`) offers the exact prior pose, the coordinated search
 * handles the joint group, and `reverifyLedger` verifies the final centres independently.
 *
 *  - Tolerance: the engine's DISTANCE_TOLERANCE_M (1.5 cm along and across the line), much tighter than a 10 cm "roughly there".
 *  - Orientation: each item keeps its OWN rotation. The plan executor translates, it never rotates, and a swapped item facing the wall it
 *    faced before is what "exchange positions" means; the prior pose's rotation is recorded in `PriorPose` for a later restore feature
 *    but is NOT part of this predicate.
 *  - Supported children (a lamp on the table) travel with their parent by the executor's moving set; locks, keep rows and every other
 *    item stay as they are (the same authority machinery as any move).
 *  - A swap whose footprints cannot both occupy the other's place is infeasible by the ordinary physical gates: partial / infeasible per the
 *    existing rules, never a legacy card.
 */

export const PRIOR_POSE_SOURCES = ['saved_scene', 'applied_history'] as const;
export interface PriorPose {
  itemId: string;
  source: (typeof PRIOR_POSE_SOURCES)[number];
  /** The design version the pose was read at. */
  designVersion: number;
  position: { x: number; z: number };
  /** Radians (rotationY of the item at that moment). Recorded, not enforced by the exchange predicate. */
  rotation: number;
}

/** The typed plan destination clause. `referenceId` is a real item id (the tool maps `ref1` to it, exactly like every other clause). */
export const OriginalPoseClauseSchema = z.object({ kind: z.literal('original_pose_of'), referenceId: z.string().min(1).max(128) }).strict();
export type OriginalPoseClause = z.infer<typeof OriginalPoseClauseSchema>;
export const isOriginalPoseClause = (clause: { kind: string }): clause is OriginalPoseClause => clause.kind === 'original_pose_of';

/** Two item centres closer than this are "already there": an exchange between them changes nothing and is refused. */
export const EXCHANGE_MIN_SEPARATION_M = 0.02;
const r4 = (value: number) => Math.round(value * 1e4) / 1e4;

/** The saved pose of an item at the design's current (= the plan's base) version; undefined for an unknown item. */
export function priorPoseOf(design: { version: number; scene: SceneDocument }, itemId: string): PriorPose | undefined {
  const item = design.scene.items.find((candidate) => candidate.id === itemId);
  if (!item) return undefined;
  return { itemId, source: 'saved_scene', designVersion: design.version, position: { x: item.position.x, z: item.position.z }, rotation: item.rotationY };
}

/** The engine clause "end on the reference's prior pose" for `subject`, or an error code when the exchange is degenerate. */
export function lowerOriginalPose(subject: PriorPose, reference: PriorPose): { ok: true; clause: SpatialDestination } | { ok: false; code: 'EXCHANGE_NOOP' | 'EXCHANGE_INVALID' } {
  if (subject.itemId === reference.itemId) return { ok: false, code: 'EXCHANGE_INVALID' };
  const distance = Math.hypot(reference.position.x - subject.position.x, reference.position.z - subject.position.z);
  if (!Number.isFinite(distance) || distance > 100) return { ok: false, code: 'EXCHANGE_INVALID' };
  if (distance < EXCHANGE_MIN_SEPARATION_M) return { ok: false, code: 'EXCHANGE_NOOP' };
  return { ok: true, clause: { kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: reference.itemId, distanceM: r4(distance) } };
}

/** What the prohibition veto sees of an exchange clause: a movement toward the reference. No distance is demanded or checked. */
export const exchangeMovementView = (clause: OriginalPoseClause): { kind: string; direction: string; referenceId: string } =>
  ({ kind: 'displacement', direction: 'toward', referenceId: clause.referenceId });
