/**
 * Candidate verification (scene-engine side). Every check re-measures the materialized candidate scene with existing code; none
 * trusts the objective key or the selector's near-tie flag.
 *
 * What this module does NOT exercise (apps/api owns these, see /tmp/renoda-s4-4/wb-sealed-proposal.md):
 *  - the plan ledger and authority digests (`validateActionPlan`, `planBindingOf`): they bind an ACTION plan to a design version;
 *    here the equivalent is `identity` (baseRevision + baseline fingerprint) over a materialized scene;
 *  - card sealing (`startPlanCardAttempt`, `storePlanCard`, `issuedPlanCardOf`): this verifier produces the verification hash that a
 *    sealed card would carry, but it seals nothing;
 *  - live revision checks (design version at accept time) and the plan executor's re-verification (`executeActionPlan`,
 *    `reverifyLedger`, final verification in AiProposeService): the server must re-run `verifyCandidate` against the CURRENT design
 *    at accept time and compare `verificationHash`;
 *  - authorization, quota, persistence, and user approval.
 */
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../../effectiveRoom';
import { polygonDistance } from '../../geometry';
import { polygonIntersectionArea } from '../../stairOverlap';
import { validateScene, type ProductDims } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { analyzeFunctionalZoning } from '../functional-zoning/analysis';
import { evaluateRelationGraph } from '../graph/evaluate';
import { hashOf } from '../graph/hash';
import { buildPieces } from '../graph/measures';
import { candidateIdOf, poseHashOf } from '../graph/select';
import type { RelationGraph } from '../graph/types';
import { appendLayoutVolumeIssues, isUnsafeLayoutIssue } from '../solve';
import { constraintsHash, type CandidateConstraints } from './constraints';

export type CheckId = 'identity' | 'inventory' | 'scope' | 'protectedPoses' | 'carried' | 'protectedRegions' | 'physicalSafety' | 'openingAccess'
  | 'mandatory' | 'functionalFloors' | 'circulation';
export const CHECK_IDS: readonly CheckId[] = Object.freeze(['identity', 'inventory', 'scope', 'protectedPoses', 'carried', 'protectedRegions', 'physicalSafety',
  'openingAccess', 'mandatory', 'functionalFloors', 'circulation']);
export type CheckOutcome = 'pass' | 'fail' | 'unmeasurable';
export interface CheckResult { readonly id: CheckId; readonly outcome: CheckOutcome; readonly itemIds: readonly string[]; readonly detail?: Readonly<Record<string, string | number>> }

/** Provisional pose tolerances (Renoda provisional): 1 mm and 0.001 rad are below any placement the editor can express. */
export const POSE_TOLERANCE = Object.freeze({ positionM: 1e-3, rotationRad: 1e-3, carriedM: 5e-3 });

export interface CandidateScene { readonly id?: string; readonly scene: SceneDocument; readonly baseRevision: string }
export interface BaselineEvidence {
  readonly unsafeKeys: readonly string[];
  readonly unreachable: readonly string[];
  readonly floorCount: number | undefined;
  readonly circulationKeys: readonly string[] | undefined;
  readonly intrusionM2: Readonly<Record<string, number>>;
}
export interface VerifyInput {
  readonly room: RoomDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly constraints: CandidateConstraints;
  readonly baseline: SceneDocument;
  readonly candidate: CandidateScene;
  /** Reusable across candidates of the same baseline (see `baselineEvidenceOf`). */
  readonly baselineEvidence?: BaselineEvidence;
}
export interface VerificationReport {
  readonly candidateId: string;
  readonly poseHash: string;
  readonly constraintsHash: string;
  readonly checks: readonly CheckResult[];
  /** True only when every check passed. An unmeasurable check is not a pass. */
  readonly verified: boolean;
  readonly failed: readonly CheckId[];
  readonly unmeasurable: readonly CheckId[];
  /** Binds candidate, constraints and outcomes. A server recomputes it at accept time and compares. */
  readonly verificationHash: string;
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const wrap = (x: number) => { const t = Math.PI * 2; const m = ((x % t) + t) % t; return Math.min(m, t - m); };
const poseMoved = (a: PlacedItem, b: PlacedItem, posTol: number = POSE_TOLERANCE.positionM) =>
  Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z) > posTol || wrap(a.rotationY - b.rotationY) > POSE_TOLERANCE.rotationRad;
/** Everything but the pose that must survive a layout change. */
const IMMUTABLE = ['productId', 'variantId', 'anchor', 'parentItemId', 'slot', 'config', 'params', 'host', 'runId', 'compositionId', 'wallIndex'] as const;

function intrusions(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>, regions: CandidateConstraints['protectedRegions']) {
  const pieces = buildPieces(scene, room, products);
  const out: Record<string, number> = {};
  for (const item of scene.items) {
    const piece = pieces.get(item.id);
    if (!piece) continue;
    for (const r of regions) {
      const area = polygonIntersectionArea(piece.shape, r.polygon as Vec2[]);
      if (area > 1e-6) out[`${r.id}|${item.id}`] = area;
    }
  }
  return out;
}

/** Evidence measured on one scene (hard issues, unreachable openings, graph floors, circulation failures, region intrusions). */
export function sceneEvidenceOf(input: Pick<VerifyInput, 'room' | 'products' | 'graph' | 'constraints'>, scene: SceneDocument): BaselineEvidence {
  const room = effectiveRoom(input.room, scene);
  let unreachable: readonly string[] = [];
  const validation = validateScene(room, scene, input.products, { walkwayWidth: DESIGN_STANDARDS.circulation.walkwayM.hard }, (blocked) => { unreachable = blocked; });
  appendLayoutVolumeIssues(scene, input.products, room.floorPolygon, validation.issues);
  const unsafeKeys = validation.issues.filter((i) => isUnsafeLayoutIssue(i)).map((i) => `${i.code}|${[...i.itemIds].sort().join(',')}`).sort();
  let floorCount: number | undefined;
  try {
    floorCount = evaluateRelationGraph(input.graph, scene, { room, products: input.products, mode: 'full', geometric: false, intendedSubjects: true }).report.metrics.floorCount;
  } catch { floorCount = undefined; }
  let circulationKeys: string[] | undefined;
  try {
    const zoning = analyzeFunctionalZoning({ room: input.room, scene, products: input.products, graph: input.graph,
      options: { circulation: { widthM: input.constraints.requiredCirculationWidthM } } });
    const findings = [...zoning.circulation.openings.flatMap((o) => o.checks), ...zoning.circulation.connections.map((c) => c.finding)];
    if (findings.some((f) => f.status === 'unmeasurable' && f.reason === 'budget')) circulationKeys = undefined;
    else circulationKeys = findings.filter((f) => f.status === 'violated').map((f) => [f.ruleId, [...f.zoneIds].sort().join(','), [...f.itemIds].sort().join(','), [...f.openingIds].sort().join(',')].join('|')).sort();
  } catch { circulationKeys = undefined; }
  return { unsafeKeys, unreachable: [...unreachable].sort(), floorCount, circulationKeys, intrusionM2: intrusions(room, scene, input.products, input.constraints.protectedRegions) };
}
export const baselineEvidenceOf = (input: Pick<VerifyInput, 'room' | 'products' | 'graph' | 'constraints' | 'baseline'>): BaselineEvidence => sceneEvidenceOf(input, input.baseline);

export function verifyCandidate(input: VerifyInput): VerificationReport {
  const { constraints: c, baseline, candidate } = input;
  const scene = candidate.scene;
  const base = new Map(baseline.items.map((i) => [i.id, i]));
  const cand = new Map(scene.items.map((i) => [i.id, i]));
  const checks: CheckResult[] = [];
  const add = (id: CheckId, outcome: CheckOutcome, itemIds: readonly string[] = [], detail?: Record<string, string | number>) =>
    checks.push({ id, outcome, itemIds: [...new Set(itemIds)].sort(lex), ...(detail ? { detail } : {}) });

  // identity
  const idOk = candidate.baseRevision === c.baseRevision && scene.roomId === baseline.roomId && poseHashOf(baseline) === c.baselineFingerprint;
  add('identity', idOk ? 'pass' : 'fail', [], { revisionMatches: Number(candidate.baseRevision === c.baseRevision), roomMatches: Number(scene.roomId === baseline.roomId),
    baselineMatches: Number(poseHashOf(baseline) === c.baselineFingerprint) });

  // inventory: same ids, same immutable properties
  const missing = [...base.keys()].filter((id) => !cand.has(id));
  const extra = [...cand.keys()].filter((id) => !base.has(id));
  const changedProps = [...base.keys()].filter((id) => cand.has(id) && IMMUTABLE.some((k) => hashOf(base.get(id)![k] ?? null) !== hashOf(cand.get(id)![k] ?? null)));
  add('inventory', missing.length + extra.length + changedProps.length === 0 ? 'pass' : 'fail', [...missing, ...extra, ...changedProps],
    { missing: missing.length, extra: extra.length, changedProperties: changedProps.length });

  const common = [...base.keys()].filter((id) => cand.has(id));
  const moved = common.filter((id) => poseMoved(base.get(id)!, cand.get(id)!));
  const hostOf = (item: PlacedItem) => item.parentItemId ?? item.slot?.hostItemId;
  const scope = new Set(c.movementScopeIds);

  // scope: a moved item must be in scope, or be carried by a moved host that is
  const movedSet = new Set(moved);
  const carriedMoves = new Set(moved.filter((id) => { const h = hostOf(base.get(id)!); return h !== undefined && movedSet.has(h); }));
  const outOfScope = moved.filter((id) => !scope.has(id) && !carriedMoves.has(id));
  add('scope', outOfScope.length === 0 ? 'pass' : 'fail', outOfScope, { moved: moved.length, outOfScope: outOfScope.length });

  // protected poses exact
  const protectedMoved = c.protectedObjectIds.filter((id) => base.has(id) && (!cand.has(id) || poseMoved(base.get(id)!, cand.get(id)!, 1e-6)));
  add('protectedPoses', protectedMoved.length === 0 ? 'pass' : 'fail', protectedMoved, { violations: protectedMoved.length });

  // carried children travel rigidly with moved hosts and never stay behind
  const carriedBad: string[] = [];
  for (const id of common) {
    const b = base.get(id)!, n = cand.get(id)!;
    const hid = hostOf(b);
    if (hid === undefined) continue;
    const hb = base.get(hid), hn = cand.get(hid);
    if (!hb || !hn) { carriedBad.push(id); continue; }
    if (!poseMoved(hb, hn)) continue;               // host stayed: a scoped child may move on it, the scope check judges that
    const d = hn.rotationY - hb.rotationY, cos = Math.cos(d), sin = Math.sin(d);
    const dx = b.position.x - hb.position.x, dz = b.position.z - hb.position.z;
    const ex = hn.position.x + dx * cos + dz * sin, ez = hn.position.z - dx * sin + dz * cos;
    const ey = hn.position.y + (b.position.y - hb.position.y);
    if (Math.hypot(n.position.x - ex, n.position.z - ez, n.position.y - ey) > POSE_TOLERANCE.carriedM || wrap(n.rotationY - (b.rotationY + d)) > POSE_TOLERANCE.rotationRad) carriedBad.push(id);
  }
  add('carried', carriedBad.length === 0 ? 'pass' : 'fail', carriedBad, { violations: carriedBad.length });

  const evidenceInput = { room: input.room, products: input.products, graph: input.graph, constraints: c };
  const be = input.baselineEvidence ?? sceneEvidenceOf(evidenceInput, baseline);
  const ce = sceneEvidenceOf(evidenceInput, scene);
  const room = effectiveRoom(input.room, scene);
  const pieces = buildPieces(scene, room, input.products);

  // protected regions: no item may intrude more than it did in the baseline
  const unmeasured = scene.items.filter((i) => !pieces.has(i.id)).map((i) => i.id);
  const grew = Object.entries(ce.intrusionM2).filter(([k, v]) => v > (be.intrusionM2[k] ?? 0) + 1e-6).map(([k]) => k.split('|')[1]!);
  add('protectedRegions', grew.length ? 'fail' : unmeasured.length && c.protectedRegions.length ? 'unmeasurable' : 'pass', grew.length ? grew : unmeasured, { newIntrusions: grew.length });

  // physical safety and opening access: nothing new relative to the baseline
  const newUnsafe = ce.unsafeKeys.filter((k) => !be.unsafeKeys.includes(k));
  add('physicalSafety', newUnsafe.length ? 'fail' : 'pass', newUnsafe.flatMap((k) => k.split('|')[1]!.split(',').filter(Boolean)), { newHardIssues: newUnsafe.length });
  const newUnreachable = ce.unreachable.filter((id) => !be.unreachable.includes(id));
  add('openingAccess', newUnreachable.length ? 'fail' : 'pass', [], { newUnreachableOpenings: newUnreachable.length });

  // mandatory requirements
  const bad: string[] = [];
  let measurable = true;
  for (const m of c.mandatory) {
    const item = cand.get(m.itemId);
    if (!item) { bad.push(m.itemId); continue; }
    if (m.kind === 'pose' && Math.hypot(item.position.x - m.x, item.position.z - m.z) > m.toleranceM) bad.push(m.itemId);
    if (m.kind === 'near') {
      const a = pieces.get(m.itemId), b = pieces.get(m.targetId);
      if (!a || !b) { measurable = false; continue; }
      if (polygonDistance(a.shape, b.shape) > m.maxGapM) bad.push(m.itemId);
    }
  }
  add('mandatory', bad.length ? 'fail' : measurable ? 'pass' : 'unmeasurable', bad, { violations: bad.length });

  // functional floors: no more graph floor violations than the baseline had
  add('functionalFloors', ce.floorCount === undefined || be.floorCount === undefined ? 'unmeasurable' : ce.floorCount > be.floorCount ? 'fail' : 'pass', [],
    { candidateFloors: ce.floorCount ?? -1, baselineFloors: be.floorCount ?? -1 });

  // required circulation (S4.2 analysis at the required width)
  const strict = c.circulationMode === 'strict';
  const bk = be.circulationKeys, ck = ce.circulationKeys;
  const circFail = ck !== undefined && (strict ? ck.length > 0 : bk !== undefined && ck.some((k) => !bk.includes(k)));
  add('circulation', ck === undefined || (!strict && bk === undefined) ? 'unmeasurable' : circFail ? 'fail' : 'pass', [], { requiredWidthM: c.requiredCirculationWidthM, failures: ck?.length ?? -1 });

  const failed = checks.filter((k) => k.outcome === 'fail').map((k) => k.id);
  const unmeasurableIds = checks.filter((k) => k.outcome === 'unmeasurable').map((k) => k.id);
  const poseHash = poseHashOf(scene);
  const ch = constraintsHash(c);
  return { candidateId: candidate.id ?? candidateIdOf(scene), poseHash, constraintsHash: ch, checks, verified: failed.length === 0 && unmeasurableIds.length === 0,
    failed, unmeasurable: unmeasurableIds, verificationHash: hashOf([poseHash, ch, candidate.baseRevision, checks.map((k) => [k.id, k.outcome, k.itemIds])]) };
}
