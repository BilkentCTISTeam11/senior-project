/**
 * Candidate verification (scene-engine side). Every check re-measures the materialized candidate scene with existing code; none
 * trusts the objective key or the selector's near-tie flag.
 *
 * Trust model: a `VerificationReport` is issued only by `verifyCandidate` (module-private brand, frozen). Anything else that claims to
 * be a report is rejected by `isIssuedReport`, and `reportVerified` recomputes `verified` from the checks (all CHECK_IDS present, all pass).
 *
 * Geometry is always measured against the BASELINE envelope (room facts and every non-item scene field of the baseline) with the
 * candidate's item poses. A candidate that changes anything outside item poses fails `sceneEnvelope` / `inventory` and cannot move the
 * geometry the other checks measure.
 *
 * Modes: 'absolute' (default, for presenting a candidate to a person): any hard safety issue, unreachable opening, protected-region
 * intrusion, floor violation or circulation failure in the candidate fails, even when the baseline already had it. 'no_regression':
 * only NEW issues fail, and a preexisting overlap (by identity) must not grow in area. Preexisting issues are always reported in
 * `preexistingIssues`; they must be disclosed to the person (see suggestion.ts).
 *
 * What this module does NOT exercise (apps/api owns these, see /tmp/renoda-s4-4/wb-sealed-proposal.md):
 *  - the plan ledger and authority digests (`validateActionPlan`, `planBindingOf`): they bind an ACTION plan to a design version;
 *    here the equivalent is `identity` (baseRevision + baseline fingerprint + room id) over a materialized scene;
 *  - card sealing (`startPlanCardAttempt`, `storePlanCard`, `issuedPlanCardOf`): this verifier produces the verification hash that a
 *    sealed card would carry, but it seals nothing;
 *  - live revision checks (design version at accept time) and the plan executor's re-verification (`executeActionPlan`,
 *    `reverifyLedger`, final verification in AiProposeService): the server must re-run `verifyCandidate` against the CURRENT design
 *    at accept time and compare `verificationHash`;
 *  - authorization, quota, persistence, and user approval.
 * Hashes here are 64-bit non-cryptographic (two FNV-1a passes) for in-engine binding only; the server seals with sha256.
 */
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../../effectiveRoom';
import { polygonDistance } from '../../geometry';
import { polygonIntersectionArea } from '../../stairOverlap';
import { validateScene, type ProductDims } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { analyzeFunctionalZoning } from '../functional-zoning/analysis';
import { evaluateRelationGraph } from '../graph/evaluate';
import { fnv1a, stableJSON } from '../graph/hash';
import { buildPieces } from '../graph/measures';
import { candidateIdOf, poseHashOf } from '../graph/select';
import type { RelationGraph } from '../graph/types';
import { appendLayoutVolumeIssues, isUnsafeLayoutIssue } from '../solve';
import { constraintsHash, validateConstraints, type CandidateConstraints } from './constraints';

export type CheckId = 'constraints' | 'identity' | 'inventory' | 'sceneEnvelope' | 'scope' | 'protectedPoses' | 'carried' | 'protectedRegions' | 'dims'
  | 'physicalSafety' | 'openingAccess' | 'mandatory' | 'functionalFloors' | 'circulation';
export const CHECK_IDS: readonly CheckId[] = Object.freeze(['constraints', 'identity', 'inventory', 'sceneEnvelope', 'scope', 'protectedPoses', 'carried',
  'protectedRegions', 'dims', 'physicalSafety', 'openingAccess', 'mandatory', 'functionalFloors', 'circulation']);
export type CheckOutcome = 'pass' | 'fail' | 'unmeasurable';
export interface CheckResult { readonly id: CheckId; readonly outcome: CheckOutcome; readonly itemIds: readonly string[]; readonly detail?: Readonly<Record<string, string | number>> }
export type VerifyMode = 'absolute' | 'no_regression';

/** Provisional pose tolerances (Renoda provisional): 1 mm and 1e-6 rad for protected poses; 1 mm / 0.001 rad for movement; 5 mm for carried children. */
export const POSE_TOLERANCE = Object.freeze({ positionM: 1e-3, rotationRad: 1e-3, protectedPositionM: 1e-6, protectedRotationRad: 1e-6, carriedM: 5e-3 });

export interface CandidateScene { readonly id?: string; readonly scene: SceneDocument; readonly baseRevision: string }
export interface Evidence {
  /** Hard issue key -> overlap area (m2) of the issue's footprints (0 when not an overlap). */
  readonly unsafe: Readonly<Record<string, number>>;
  readonly unreachable: readonly string[];
  readonly floorKeys: readonly string[] | undefined;
  readonly circulationKeys: readonly string[] | undefined;
  /** `${regionId}|${itemId}` -> intrusion area (m2). */
  readonly intrusionM2: Readonly<Record<string, number>>;
  /** Items without a measurable footprint (no product dimensions). */
  readonly unmeasured: readonly string[];
}
/** Kept for callers of the first round. */
export type BaselineEvidence = Evidence;
export interface VerifyContext {
  readonly room: RoomDocument;
  /** The design's room id as loaded by the caller; must equal baseline and candidate `roomId`. */
  readonly roomId?: string;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly constraints: CandidateConstraints;
  readonly baseline: SceneDocument;
  /** Default 'absolute'. */
  readonly mode?: VerifyMode;
}
export interface VerifyInput extends VerifyContext {
  readonly candidate: CandidateScene;
  /** Reusable across candidates of the same context (see `baselineEvidenceOf`). */
  readonly baselineEvidence?: Evidence;
}
export interface VerificationReport {
  readonly candidateId: string;
  readonly poseHash: string;
  /** Hash of the complete candidate scene (every field), not only poses. */
  readonly sceneHash: string;
  readonly baselineHash: string;
  readonly constraintsHash: string;
  readonly mode: VerifyMode;
  readonly baseRevision: string;
  readonly checks: readonly CheckResult[];
  /** True only when every check passed. An unmeasurable check is not a pass. */
  readonly verified: boolean;
  readonly failed: readonly CheckId[];
  readonly unmeasurable: readonly CheckId[];
  /** Hard issues / floor violations / circulation failures / region intrusions that the BASELINE already had and the candidate still has. */
  readonly preexistingIssues: number;
  /** Binds candidate, baseline, constraints, mode and outcomes. A server recomputes it at accept time and compares. */
  readonly verificationHash: string;
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const wrap = (x: number) => { const t = Math.PI * 2; const m = ((x % t) + t) % t; return Math.min(m, t - m); };
/** 64-bit non-cryptographic content hash over the stable JSON of any value. */
export function fullHashOf(value: unknown): string { const s = stableJSON(value); return fnv1a(s) + fnv1a([...s].reverse().join('')); }
export const sceneHashOf = (scene: SceneDocument): string => fullHashOf(scene);
const posePart = (item: PlacedItem) => ({ ...item, position: undefined, rotationY: undefined });
const hostsOf = (item: PlacedItem, declared: ReadonlyMap<string, readonly string[]> = new Map()): string[] =>
  [...new Set([item.parentItemId, item.slot?.hostItemId, ...(declared.get(item.id) ?? [])].filter((h): h is string => h !== undefined))];
const poseMoved = (a: PlacedItem, b: PlacedItem, posTol: number = POSE_TOLERANCE.positionM, rotTol: number = POSE_TOLERANCE.rotationRad) =>
  Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z) > posTol || wrap(a.rotationY - b.rotationY) > rotTol;

const ISSUED = new WeakSet<object>();
/** True only for a report object created by `verifyCandidate` in this module instance. */
export const isIssuedReport = (r: unknown): r is VerificationReport => typeof r === 'object' && r !== null && ISSUED.has(r);
/** Recomputes the verdict from the checks: every CHECK_ID exactly once and every outcome 'pass'. Ignores the report's own `verified`. */
export function reportVerified(report: Pick<VerificationReport, 'checks'>): boolean {
  return CHECK_IDS.every((id) => report.checks.filter((c) => c.id === id).length === 1 && report.checks.find((c) => c.id === id)!.outcome === 'pass')
    && report.checks.length === CHECK_IDS.length;
}
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
}

/** Evidence of `itemsScene`'s item poses measured inside the BASELINE envelope. */
export function evidenceOf(ctx: Pick<VerifyContext, 'room' | 'products' | 'graph' | 'constraints' | 'baseline'>, itemsScene: SceneDocument): Evidence {
  const scene: SceneDocument = { ...ctx.baseline, items: itemsScene.items };
  const room = effectiveRoom(ctx.room, scene);
  const pieces = buildPieces(scene, room, ctx.products);
  const unmeasured = scene.items.filter((i) => !pieces.has(i.id)).map((i) => i.id).sort(lex);
  let unreachable: readonly string[] = [];
  const validation = validateScene(room, scene, ctx.products, { walkwayWidth: DESIGN_STANDARDS.circulation.walkwayM.hard }, (blocked) => { unreachable = blocked; });
  appendLayoutVolumeIssues(scene, ctx.products, room.floorPolygon, validation.issues);
  const unsafe: Record<string, number> = {};
  for (const i of validation.issues) {
    if (!isUnsafeLayoutIssue(i)) continue;
    const ids = [...i.itemIds].sort(lex);
    let area = 0;
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      const pa = pieces.get(ids[a]!), pb = pieces.get(ids[b]!);
      if (pa && pb) area += polygonIntersectionArea(pa.shape, pb.shape as Vec2[]);
    }
    unsafe[`${i.code}|${ids.join(',')}`] = Math.max(unsafe[`${i.code}|${ids.join(',')}`] ?? 0, area);
  }
  let floorKeys: string[] | undefined;
  try {
    const ev = evaluateRelationGraph(ctx.graph, scene, { room, products: ctx.products, mode: 'full', geometric: false, intendedSubjects: true });
    floorKeys = ev.report.functional.violations.filter((v) => v.severity === 'floor').map((v) => `${v.ruleId}|${[...v.itemIds].sort(lex).join(',')}`).sort(lex);
  } catch { floorKeys = undefined; }
  let circulationKeys: string[] | undefined;
  try {
    const zoning = analyzeFunctionalZoning({ room: ctx.room, scene, products: ctx.products, graph: ctx.graph, options: { circulation: { widthM: ctx.constraints.requiredCirculationWidthM } } });
    const findings = [...zoning.circulation.openings.flatMap((o) => o.checks), ...zoning.circulation.connections.map((c) => c.finding)];
    circulationKeys = findings.some((f) => f.status === 'unmeasurable' && f.reason === 'budget') ? undefined
      : findings.filter((f) => f.status === 'violated').map((f) => [f.ruleId, [...f.zoneIds].sort(lex).join(','), [...f.itemIds].sort(lex).join(','), [...f.openingIds].sort(lex).join(',')].join('|')).sort(lex);
  } catch { circulationKeys = undefined; }
  const intrusionM2: Record<string, number> = {};
  for (const item of scene.items) {
    const piece = pieces.get(item.id);
    if (!piece) continue;
    for (const r of ctx.constraints.protectedRegions) {
      const area = polygonIntersectionArea(piece.shape, r.polygon as Vec2[]);
      if (area > 1e-6) intrusionM2[`${r.id}|${item.id}`] = area;
    }
  }
  return { unsafe, unreachable: [...unreachable].sort(lex), floorKeys, circulationKeys, intrusionM2, unmeasured };
}
export const baselineEvidenceOf = (ctx: Pick<VerifyContext, 'room' | 'products' | 'graph' | 'constraints' | 'baseline'>): Evidence => evidenceOf(ctx, ctx.baseline);

export function verifyCandidate(input: VerifyInput): VerificationReport {
  const { constraints: c, baseline, candidate } = input;
  const mode: VerifyMode = input.mode ?? 'absolute';
  const scene = candidate.scene;
  const checks: CheckResult[] = [];
  const add = (id: CheckId, outcome: CheckOutcome, itemIds: readonly string[] = [], detail?: Record<string, string | number>) =>
    checks.push({ id, outcome, itemIds: [...new Set(itemIds)].sort(lex), ...(detail ? { detail } : {}) });
  const poseHash = poseHashOf(scene), sceneHash = sceneHashOf(scene), baselineHash = sceneHashOf(baseline);
  const finish = (preexisting: number): VerificationReport => {
    const failed = checks.filter((k) => k.outcome === 'fail').map((k) => k.id);
    const unmeasurable = checks.filter((k) => k.outcome === 'unmeasurable').map((k) => k.id);
    const ch = (() => { try { return constraintsHash(c); } catch { return 'invalid'; } })();
    const report: VerificationReport = {
      candidateId: candidate.id ?? candidateIdOf(scene), poseHash, sceneHash, baselineHash, constraintsHash: ch, mode, baseRevision: candidate.baseRevision,
      checks, verified: false, failed, unmeasurable, preexistingIssues: preexisting,
      verificationHash: fullHashOf([sceneHash, baselineHash, ch, mode, candidate.baseRevision, checks.map((k) => [k.id, k.outcome, k.itemIds])]),
    };
    const out = { ...report, verified: reportVerified(report) };
    deepFreeze(out);
    ISSUED.add(out);
    return out;
  };

  // constraints: structural validity; the verifier never trusts constraint data it has not validated
  const valid = validateConstraints(c);
  if (!valid.ok) {
    for (const id of CHECK_IDS) add(id, id === 'constraints' ? 'fail' : 'unmeasurable', [], id === 'constraints' ? { issues: valid.issues.length } : undefined);
    return finish(0);
  }
  add('constraints', 'pass');

  const base = new Map(baseline.items.map((i) => [i.id, i]));
  const cand = new Map(scene.items.map((i) => [i.id, i]));

  // identity: revision, baseline fingerprint, room, and that every id the constraints name exists in the baseline
  const named = [...c.protectedObjectIds, ...c.movementScopeIds, ...(c.carried ?? []).flatMap((p) => [p.hostId, p.childId]), ...c.mandatory.flatMap((m) => m.kind === 'near' ? [m.itemId, m.targetId] : [m.itemId])];
  const unknownIds = [...new Set(named.filter((id) => !base.has(id)))];
  const revisionOk = candidate.baseRevision === c.baseRevision, roomOk = scene.roomId === baseline.roomId && (input.roomId === undefined || input.roomId === scene.roomId);
  const fingerprintOk = poseHashOf(baseline) === c.baselineFingerprint;
  add('identity', revisionOk && roomOk && fingerprintOk && unknownIds.length === 0 ? 'pass' : 'fail', unknownIds,
    { revisionMatches: Number(revisionOk), roomMatches: Number(roomOk), baselineMatches: Number(fingerprintOk), unknownIds: unknownIds.length });

  // inventory: same ids and every item field except the pose unchanged (productId, variant, config, params, assetVersion, origin, ...)
  const missing = [...base.keys()].filter((id) => !cand.has(id));
  const extra = [...cand.keys()].filter((id) => !base.has(id));
  const changedProps = [...base.keys()].filter((id) => cand.has(id) && fullHashOf(posePart(base.get(id)!)) !== fullHashOf(posePart(cand.get(id)!)));
  add('inventory', missing.length + extra.length + changedProps.length === 0 ? 'pass' : 'fail', [...missing, ...extra, ...changedProps],
    { missing: missing.length, extra: extra.length, changedProperties: changedProps.length });

  // sceneEnvelope: everything that is not an item (designZones, walls, openings, lighting, floor, kitchenRuns, compositions, ...) is unchanged
  const envelope = (s: SceneDocument) => fullHashOf({ ...s, items: undefined });
  add('sceneEnvelope', envelope(baseline) === envelope(scene) ? 'pass' : 'fail');

  const common = [...base.keys()].filter((id) => cand.has(id));
  const moved = common.filter((id) => poseMoved(base.get(id)!, cand.get(id)!));
  const scope = new Set(c.movementScopeIds);
  const declared = new Map<string, string[]>();
  for (const p of c.carried ?? []) declared.set(p.childId, [...(declared.get(p.childId) ?? []), p.hostId]);

  // scope: a moved item must be in scope, or be carried by a moved host
  const movedSet = new Set(moved);
  const carriedMoves = new Set(moved.filter((id) => hostsOf(base.get(id)!, declared).some((h) => movedSet.has(h))));
  const outOfScope = moved.filter((id) => !scope.has(id) && !carriedMoves.has(id));
  add('scope', outOfScope.length === 0 ? 'pass' : 'fail', outOfScope, { moved: moved.length, outOfScope: outOfScope.length });

  // protected poses exact (1e-6 m and 1e-6 rad)
  const protectedMoved = c.protectedObjectIds.filter((id) => base.has(id) && (!cand.has(id) || poseMoved(base.get(id)!, cand.get(id)!, POSE_TOLERANCE.protectedPositionM, POSE_TOLERANCE.protectedRotationRad)));
  add('protectedPoses', protectedMoved.length === 0 ? 'pass' : 'fail', protectedMoved, { violations: protectedMoved.length });

  // carried children travel rigidly with moved hosts, for BOTH parentItemId and slot.hostItemId
  const carriedBad: string[] = [];
  for (const id of common) {
    const b = base.get(id)!, n = cand.get(id)!;
    for (const hid of hostsOf(b, declared)) {
      const hb = base.get(hid), hn = cand.get(hid);
      if (!hb || !hn) { carriedBad.push(id); continue; }
      if (!poseMoved(hb, hn)) {
        // a declared child may not move alone either
        if (declared.get(id)?.includes(hid) && poseMoved(b, n)) carriedBad.push(id);
        continue;
      }
      const d = hn.rotationY - hb.rotationY, cos = Math.cos(d), sin = Math.sin(d);
      const dx = b.position.x - hb.position.x, dz = b.position.z - hb.position.z;
      const ex = hn.position.x + dx * cos + dz * sin, ez = hn.position.z - dx * sin + dz * cos, ey = hn.position.y + (b.position.y - hb.position.y);
      if (Math.hypot(n.position.x - ex, n.position.z - ez, n.position.y - ey) > POSE_TOLERANCE.carriedM || wrap(n.rotationY - (b.rotationY + d)) > POSE_TOLERANCE.rotationRad) carriedBad.push(id);
    }
  }
  add('carried', carriedBad.length === 0 ? 'pass' : 'fail', carriedBad, { violations: carriedBad.length });

  // evidence inside the BASELINE envelope
  const ctx = { room: input.room, products: input.products, graph: input.graph, constraints: c, baseline };
  const be = input.baselineEvidence ?? baselineEvidenceOf(ctx);
  const ce = evidenceOf(ctx, scene);
  const unmeasured = [...new Set([...be.unmeasured, ...ce.unmeasured])].sort(lex);
  const measurable = unmeasured.length === 0;
  let preexisting = 0;
  add('dims', measurable ? 'pass' : 'unmeasurable', unmeasured, { unmeasuredItems: unmeasured.length });

  // protected regions. Product decision: zero-area flush contact is not intrusion, and protected objects that did not move are exempt (they cannot intrude by construction)
  const exempt = new Set(c.protectedObjectIds);
  const intr = Object.entries(ce.intrusionM2).filter(([k]) => !exempt.has(k.split('|')[1]!));
  const intrBad = intr.filter(([k, v]) => mode === 'absolute' || v > (be.intrusionM2[k] ?? 0) + 1e-6);
  preexisting += intr.filter(([k]) => k in be.intrusionM2).length;
  add('protectedRegions', !measurable ? 'unmeasurable' : intrBad.length ? 'fail' : 'pass', intrBad.map(([k]) => k.split('|')[1]!), { intrusions: intrBad.length });

  // physical safety and opening access
  const unsafeBad = Object.entries(ce.unsafe).filter(([k, area]) => mode === 'absolute' || !(k in be.unsafe) || area > be.unsafe[k]! + 1e-6);
  const unsafePre = Object.keys(ce.unsafe).filter((k) => k in be.unsafe);
  preexisting += unsafePre.length;
  add('physicalSafety', !measurable ? 'unmeasurable' : unsafeBad.length ? 'fail' : 'pass', unsafeBad.flatMap(([k]) => k.split('|')[1]!.split(',').filter(Boolean)),
    { hardIssues: Object.keys(ce.unsafe).length, failing: unsafeBad.length, preexisting: unsafePre.length });
  const unreachBad = mode === 'absolute' ? ce.unreachable : ce.unreachable.filter((id) => !be.unreachable.includes(id));
  preexisting += ce.unreachable.filter((id) => be.unreachable.includes(id)).length;
  add('openingAccess', !measurable ? 'unmeasurable' : unreachBad.length ? 'fail' : 'pass', [], { unreachableOpenings: ce.unreachable.length, failing: unreachBad.length });

  // mandatory requirements
  const bad: string[] = [];
  let mandatoryMeasurable = true;
  const pieces = buildPieces({ ...baseline, items: scene.items }, effectiveRoom(input.room, baseline), input.products);
  for (const m of c.mandatory) {
    const item = cand.get(m.itemId);
    if (!item) { bad.push(m.itemId); continue; }
    if (m.kind === 'pose' && Math.hypot(item.position.x - m.x, item.position.z - m.z) > m.toleranceM) bad.push(m.itemId);
    if (m.kind === 'near') {
      const a = pieces.get(m.itemId), b = pieces.get(m.targetId);
      if (!a || !b) { mandatoryMeasurable = false; continue; }
      if (polygonDistance(a.shape, b.shape) > m.maxGapM) bad.push(m.itemId);
    }
  }
  add('mandatory', bad.length ? 'fail' : mandatoryMeasurable ? 'pass' : 'unmeasurable', bad, { violations: bad.length });

  // functional floors, by identity
  const fb = be.floorKeys, fc = ce.floorKeys;
  const floorBad = fc === undefined ? [] : mode === 'absolute' ? fc : fc.filter((k) => !fb?.includes(k));
  if (fc && fb) preexisting += fc.filter((k) => fb.includes(k)).length;
  add('functionalFloors', !measurable || fc === undefined || (mode === 'no_regression' && fb === undefined) ? 'unmeasurable' : floorBad.length ? 'fail' : 'pass',
    [], { floorViolations: fc?.length ?? -1, failing: floorBad.length });

  // required circulation (S4.2 analysis at the required width)
  const bk = be.circulationKeys, ck = ce.circulationKeys;
  const circBad = ck === undefined ? [] : mode === 'absolute' ? ck : ck.filter((k) => !bk?.includes(k));
  if (ck && bk) preexisting += ck.filter((k) => bk.includes(k)).length;
  add('circulation', !measurable || ck === undefined || (mode === 'no_regression' && bk === undefined) ? 'unmeasurable' : circBad.length ? 'fail' : 'pass',
    [], { requiredWidthM: c.requiredCirculationWidthM, failures: ck?.length ?? -1, failing: circBad.length });

  return finish(preexisting);
}
