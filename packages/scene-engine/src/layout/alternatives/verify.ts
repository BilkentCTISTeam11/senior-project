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
import { advisoryEvidenceOf, diffAdvisory, geometricHosts, geometricHostsDetailed, isFlatCovering, protectedRegionVerdict, requiredCirculation, rigidVerdict, routeDestinationIds, S45,
  type AdvisoryEvidence, type AdvisoryReport, type RegionFinding, type RequiredCirculationResult, type RouteEvidence } from './policy';

export * from './policy';

export type CheckId = 'constraints' | 'identity' | 'inventory' | 'sceneEnvelope' | 'scope' | 'protectedPoses' | 'carried' | 'protectedRegions' | 'dims'
  | 'physicalSafety' | 'openingAccess' | 'mandatory' | 'functionalFloors' | 'circulation' | 'requiredCirculation' | 'advisory';
/** The s4.4 check set (the default policy). Unchanged. */
export const CHECK_IDS: readonly CheckId[] = Object.freeze(['constraints', 'identity', 'inventory', 'sceneEnvelope', 'scope', 'protectedPoses', 'carried',
  'protectedRegions', 'dims', 'physicalSafety', 'openingAccess', 'mandatory', 'functionalFloors', 'circulation']);
/** The s4.5 HARD checks (always enforced, fail closed; no-regression never applies to them). */
export const HARD_CHECK_IDS_S45: readonly CheckId[] = Object.freeze(['constraints', 'identity', 'inventory', 'sceneEnvelope', 'scope', 'protectedPoses', 'carried',
  'protectedRegions', 'dims', 'physicalSafety', 'openingAccess', 'mandatory', 'requiredCirculation']);
/** The s4.5 check set: the hard checks plus the single `advisory` no-regression check (functionalFloors and the rest of circulation live inside it). */
export const CHECK_IDS_S45: readonly CheckId[] = Object.freeze([...HARD_CHECK_IDS_S45, 'advisory']);
/** 'contradictory' (s4.5): two explicit instructions cannot both hold (a protected, unmoved object inside an explicitly protected region). Never verified. */
export type CheckOutcome = 'pass' | 'fail' | 'unmeasurable' | 'contradictory';
export interface CheckResult {
  readonly id: CheckId; readonly outcome: CheckOutcome; readonly itemIds: readonly string[]; readonly detail?: Readonly<Record<string, string | number>>;
  /** s4.5: the failure is "uncertain" (inside the +-eps band, a sliver, or an unproven route); it counts as a fail and is disclosed as uncertain. */
  readonly uncertain?: true;
}
export type VerifyMode = 'absolute' | 'no_regression';
/** 's4.4' (default, unchanged) or 's4.5' (hard / advisory split, analytic circulation, contradictions). */
export type VerifyPolicy = 's4.4' | 's4.5';
export type HardStatus = 'pass' | 'fail' | 'uncertain' | 'contradictory';
export interface HardReport { readonly status: HardStatus; readonly failed: readonly CheckId[]; readonly uncertain: readonly CheckId[]; readonly contradictory: readonly CheckId[] }
export interface Contradiction { readonly kind: 'protected_object_in_protected_region'; readonly itemId: string; readonly regionId: string; readonly areaM2: number; readonly penetrationM: number }

/** Provisional pose tolerances (Renoda provisional): 1 mm and 1e-6 rad for protected poses; 1 mm / 0.001 rad for movement; 5 mm for carried children. */
export const POSE_TOLERANCE = Object.freeze({ positionM: 1e-3, rotationRad: 1e-3, protectedPositionM: 1e-6, protectedRotationRad: 1e-6, carriedM: 5e-3 });

export interface CandidateScene { readonly id?: string; readonly scene: SceneDocument; readonly baseRevision: string }
export interface Evidence {
  /** Hard issue key -> overlap area (m2) of the issue's footprints (0 when not an overlap). */
  readonly unsafe: Readonly<Record<string, number>>;
  readonly unreachable: readonly string[];
  readonly floorKeys: readonly string[] | undefined;
  readonly circulationKeys: readonly string[] | undefined;
  /** s4.5: measured advisory issues (floors and the rest of circulation) of this scene. Present only under `policy: 's4.5'`. */
  readonly advisory?: AdvisoryEvidence;
  /** s4.5: the analytic hard route analysis of this scene (candidate evidence only). */
  readonly requiredRoutes?: RequiredCirculationResult;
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
  /** Default 'absolute'. Ignored by the s4.5 policy, whose hard checks are always absolute and whose advisory checks are always no-regression. */
  readonly policy?: VerifyPolicy;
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
  /** The verification policy this report was produced under. */
  readonly policy: VerifyPolicy;
  readonly baseRevision: string;
  readonly checks: readonly CheckResult[];
  /** s4.5 only. */
  readonly hard?: HardReport;
  /** s4.5 only: no-regression result of the advisory checks (functional floors and the rest of the S4.2 circulation analysis). */
  readonly advisory?: AdvisoryReport;
  /** s4.5 only: contradictory explicit instructions (never resolved by guessing). */
  readonly contradictions?: readonly Contradiction[];
  /** s4.5 only: the analytic route verdicts of `requiredCirculation`, with the measured band of every route that is not a pass. */
  readonly routes?: readonly RouteEvidence[];
  /** s4.5 only: where the hard route destinations came from ('default_A1' = every door to every seat and bed). */
  readonly routeBasis?: 'explicit' | 'default_A1' | 'default_A1_no_destinations';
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
/**
 * Recomputes the verdict from the checks: every check id of the report's policy exactly once and every outcome 'pass'. Ignores the report's own
 * `verified`. Under s4.5 that is every hard check (a contradiction or an uncertain hard outcome is not a pass) AND the advisory no-regression check.
 */
export function reportVerified(report: Pick<VerificationReport, 'checks'> & { readonly policy?: VerifyPolicy }): boolean {
  const ids = report.policy === 's4.5' ? CHECK_IDS_S45 : CHECK_IDS;
  return ids.every((id) => report.checks.filter((c) => c.id === id).length === 1 && report.checks.find((c) => c.id === id)!.outcome === 'pass')
    && report.checks.length === ids.length;
}
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
}

/** Evidence of `itemsScene`'s item poses measured inside the BASELINE envelope. */
export function evidenceOf(ctx: Pick<VerifyContext, 'room' | 'products' | 'graph' | 'constraints' | 'baseline'> & { readonly policy?: VerifyPolicy }, itemsScene: SceneDocument,
  opts: { readonly routes?: boolean } = {}): Evidence {
  const s45 = ctx.policy === 's4.5';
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
  let circulationKeys: string[] | undefined;
  let advisory: AdvisoryEvidence | undefined;
  let requiredRoutes: RequiredCirculationResult | undefined;
  if (s45) {
    // s4.5: the legacy by-identity keys are replaced by measured advisory issues, and the destination items of the hard routes are
    // excluded from the advisory raster (they are judged analytically by `requiredCirculation`).
    const dest = new Set(routeDestinationIds(ctx.constraints, pieces));
    advisory = advisoryEvidenceOf({ room: ctx.room, scene, effectiveRoomForGraph: room, products: ctx.products, graph: ctx.graph,
      widthM: ctx.constraints.requiredCirculationWidthM, supersededItemIds: dest });
    if (opts.routes) {
      try { requiredRoutes = requiredCirculation({ room, scene, products: ctx.products, constraints: ctx.constraints }); } catch { requiredRoutes = undefined; }
    }
  } else {
    try {
      const ev = evaluateRelationGraph(ctx.graph, scene, { room, products: ctx.products, mode: 'full', geometric: false, intendedSubjects: true });
      floorKeys = ev.report.functional.violations.filter((v) => v.severity === 'floor').map((v) => `${v.ruleId}|${[...v.itemIds].sort(lex).join(',')}`).sort(lex);
    } catch { floorKeys = undefined; }
    try {
      const zoning = analyzeFunctionalZoning({ room: ctx.room, scene, products: ctx.products, graph: ctx.graph, options: { circulation: { widthM: ctx.constraints.requiredCirculationWidthM } } });
      const findings = [...zoning.circulation.openings.flatMap((o) => o.checks), ...zoning.circulation.connections.map((c) => c.finding)];
      circulationKeys = findings.some((f) => f.status === 'unmeasurable' && f.reason === 'budget') ? undefined
        : findings.filter((f) => f.status === 'violated').map((f) => [f.ruleId, [...f.zoneIds].sort(lex).join(','), [...f.itemIds].sort(lex).join(','), [...f.openingIds].sort(lex).join(',')].join('|')).sort(lex);
    } catch { circulationKeys = undefined; }
  }
  const intrusionM2: Record<string, number> = {};
  for (const item of scene.items) {
    const piece = pieces.get(item.id);
    if (!piece) continue;
    for (const r of ctx.constraints.protectedRegions) {
      const area = polygonIntersectionArea(piece.shape, r.polygon as Vec2[]);
      if (area > 1e-6) intrusionM2[`${r.id}|${item.id}`] = area;
    }
  }
  return { unsafe, unreachable: [...unreachable].sort(lex), floorKeys, circulationKeys, ...(advisory ? { advisory } : {}), ...(opts.routes && s45 ? { requiredRoutes } : {}), intrusionM2, unmeasured };
}
export const baselineEvidenceOf = (ctx: Pick<VerifyContext, 'room' | 'products' | 'graph' | 'constraints' | 'baseline'> & { readonly policy?: VerifyPolicy }): Evidence => evidenceOf(ctx, ctx.baseline);

export function verifyCandidate(input: VerifyInput): VerificationReport {
  const { constraints: c, baseline, candidate } = input;
  const mode: VerifyMode = input.mode ?? 'absolute';
  const policy: VerifyPolicy = input.policy === 's4.5' ? 's4.5' : 's4.4';
  const s45 = policy === 's4.5';
  const scene = candidate.scene;
  const checks: CheckResult[] = [];
  const add = (id: CheckId, outcome: CheckOutcome, itemIds: readonly string[] = [], detail?: Record<string, string | number>, uncertain?: boolean) =>
    checks.push({ id, outcome, itemIds: [...new Set(itemIds)].sort(lex), ...(detail ? { detail } : {}), ...(uncertain ? { uncertain: true as const } : {}) });
  const poseHash = poseHashOf(scene), sceneHash = sceneHashOf(scene), baselineHash = sceneHashOf(baseline);
  const s45Extra: { advisory?: AdvisoryReport; contradictions: Contradiction[]; routes?: RequiredCirculationResult } = { contradictions: [] };
  const finish = (preexisting: number): VerificationReport => {
    const failed = checks.filter((k) => k.outcome === 'fail').map((k) => k.id);
    const unmeasurable = checks.filter((k) => k.outcome === 'unmeasurable').map((k) => k.id);
    const ch = (() => { try { return constraintsHash(c); } catch { return 'invalid'; } })();
    const base0 = {
      candidateId: candidate.id ?? candidateIdOf(scene), poseHash, sceneHash, baselineHash, constraintsHash: ch, mode, policy, baseRevision: candidate.baseRevision,
      checks, verified: false, failed, unmeasurable, preexistingIssues: preexisting,
    };
    let report: VerificationReport;
    if (!s45) {
      // s4.4: the hash input is exactly the pre-policy one (no policy term), so `policy: 's4.4'` hashes are unchanged
      report = { ...base0, verificationHash: fullHashOf([sceneHash, baselineHash, ch, mode, candidate.baseRevision, checks.map((k) => [k.id, k.outcome, k.itemIds])]) };
    } else {
      const hardChecks = checks.filter((k) => k.id !== 'advisory');
      const hFailed = hardChecks.filter((k) => k.outcome === 'fail' && !k.uncertain).map((k) => k.id);
      const hUncertain = hardChecks.filter((k) => k.outcome === 'unmeasurable' || (k.outcome === 'fail' && k.uncertain)).map((k) => k.id);
      const hContra = hardChecks.filter((k) => k.outcome === 'contradictory').map((k) => k.id);
      const hard: HardReport = { status: hFailed.length ? 'fail' : hContra.length ? 'contradictory' : hUncertain.length ? 'uncertain' : 'pass', failed: hFailed, uncertain: hUncertain, contradictory: hContra };
      const adv = s45Extra.advisory;
      const routes = s45Extra.routes?.routes;
      report = {
        ...base0, hard, ...(adv ? { advisory: adv } : {}), contradictions: s45Extra.contradictions, ...(routes ? { routes, routeBasis: s45Extra.routes!.basis } : {}),
        verificationHash: fullHashOf([sceneHash, baselineHash, ch, mode, 's4.5', candidate.baseRevision, checks.map((k) => [k.id, k.outcome, k.itemIds, k.uncertain === true]),
          adv ? [adv.status, adv.introduced.map((e) => e.id), adv.worsened.map((e) => e.id), adv.preexisting.map((e) => [e.id, e.candidate]), adv.resolved.map((e) => e.id), adv.unmeasured] : null,
          s45Extra.contradictions.map((x) => [x.itemId, x.regionId]), routes ? routes.map((r) => [r.key, r.verdict]) : null]),
      };
    }
    const out = { ...report, verified: reportVerified(report) };
    deepFreeze(out);
    ISSUED.add(out);
    return out;
  };
  const ids = s45 ? CHECK_IDS_S45 : CHECK_IDS;

  // constraints: structural validity; the verifier never trusts constraint data it has not validated
  const valid = validateConstraints(c);
  if (!valid.ok) {
    for (const id of ids) add(id, id === 'constraints' ? 'fail' : 'unmeasurable', [], id === 'constraints' ? { issues: valid.issues.length } : undefined);
    return finish(0);
  }
  add('constraints', 'pass');

  const base = new Map(baseline.items.map((i) => [i.id, i]));
  const cand = new Map(scene.items.map((i) => [i.id, i]));

  // identity: revision, baseline fingerprint, room, and that every id the constraints name exists in the baseline
  const routeIds = s45 ? (c.requiredRoutes ?? []).flatMap((r) => r.to.kind === 'item' ? [r.to.itemId] : []) : [];
  const named = [...c.protectedObjectIds, ...c.movementScopeIds, ...(c.carried ?? []).flatMap((p) => [p.hostId, p.childId]), ...c.mandatory.flatMap((m) => m.kind === 'near' ? [m.itemId, m.targetId] : [m.itemId]), ...routeIds];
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
  // s4.5: geometric support relations of the BASELINE (child footprint inside the host top, resting on it, not floor anchored)
  const geo = new Map<string, string[]>();
  const geoUnsure = new Map<string, string[]>(); // support relations the polygon clipper could not decide (uncertain carry)
  const baselinePieces = s45 ? buildPieces(baseline, effectiveRoom(input.room, baseline), input.products) : undefined;
  if (s45 && baselinePieces) {
    const detailed = geometricHostsDetailed(new Map([...baselinePieces].map(([id, p]) => [id, { item: p.item, shape: p.shape, heightM: p.dims.height }])));
    for (const [child, hs] of detailed.hosts) geo.set(child, hs);
    for (const [child, hs] of detailed.uncertain) geoUnsure.set(child, hs);
  }
  const followHosts = (item: PlacedItem): string[] => [...new Set([...hostsOf(item, declared), ...(geo.get(item.id) ?? [])])];

  // scope: a moved item must be in scope, or be carried by a moved host
  const movedSet = new Set(moved);
  const carriedMoves = new Set(moved.filter((id) => (s45 ? followHosts(base.get(id)!) : hostsOf(base.get(id)!, declared)).some((h) => movedSet.has(h))));
  const outOfScope = moved.filter((id) => !scope.has(id) && !carriedMoves.has(id));
  add('scope', outOfScope.length === 0 ? 'pass' : 'fail', outOfScope, { moved: moved.length, outOfScope: outOfScope.length });

  // protected poses exact (1e-6 m and 1e-6 rad)
  const protectedMoved = c.protectedObjectIds.filter((id) => base.has(id) && (!cand.has(id) || poseMoved(base.get(id)!, cand.get(id)!, POSE_TOLERANCE.protectedPositionM, POSE_TOLERANCE.protectedRotationRad)));
  add('protectedPoses', protectedMoved.length === 0 ? 'pass' : 'fail', protectedMoved, { violations: protectedMoved.length });

  // carried children travel rigidly with moved hosts, for BOTH parentItemId and slot.hostItemId
  const carriedBad: string[] = [], carriedUncertain: string[] = [];
  for (const id of common) {
    const b = base.get(id)!, n = cand.get(id)!;
    for (const hid of (s45 ? followHosts(b) : hostsOf(b, declared))) {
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
      const devM = Math.hypot(n.position.x - ex, n.position.z - ez, n.position.y - ey), devRad = wrap(n.rotationY - (b.rotationY + d));
      if (s45) {
        const v = rigidVerdict(devM, devRad);
        if (v === 'fail') carriedBad.push(id); else if (v === 'uncertain') carriedUncertain.push(id);
      } else if (devM > POSE_TOLERANCE.carriedM || devRad > POSE_TOLERANCE.rotationRad) carriedBad.push(id);
    }
  }
  // an undecidable support relation: if either the host or the child moved, whether the child had to travel with the host is unknown
  for (const [id, hs] of geoUnsure) {
    const b = base.get(id), n = cand.get(id);
    if (b && n && hs.some((h) => { const hb = base.get(h), hn = cand.get(h); return !!hb && !!hn && (poseMoved(hb, hn) || poseMoved(b, n)); })) carriedUncertain.push(id);
  }
  if (s45 && carriedBad.length === 0 && carriedUncertain.length) add('carried', 'fail', [...new Set(carriedUncertain)].sort(lex), { violations: 0, uncertain: new Set(carriedUncertain).size }, true);
  else add('carried', carriedBad.length === 0 ? 'pass' : 'fail', carriedBad, { violations: carriedBad.length });

  // evidence inside the BASELINE envelope
  const ctx = { room: input.room, products: input.products, graph: input.graph, constraints: c, baseline, ...(s45 ? { policy } : {}) };
  const be = input.baselineEvidence && (!s45 || input.baselineEvidence.advisory) ? input.baselineEvidence : baselineEvidenceOf(ctx);
  const ce = evidenceOf(ctx, scene, { routes: s45 });
  const unmeasured = [...new Set([...be.unmeasured, ...ce.unmeasured])].sort(lex);
  const measurable = unmeasured.length === 0;
  let preexisting = 0;
  add('dims', measurable ? 'pass' : 'unmeasurable', unmeasured, { unmeasuredItems: unmeasured.length });

  if (!s45) {
    // protected regions. Product decision: zero-area flush contact is not intrusion, and protected objects that did not move are exempt (they cannot intrude by construction)
    const exempt = new Set(c.protectedObjectIds);
    const intr = Object.entries(ce.intrusionM2).filter(([k]) => !exempt.has(k.split('|')[1]!));
    const intrBad = intr.filter(([k, v]) => mode === 'absolute' || v > (be.intrusionM2[k] ?? 0) + 1e-6);
    preexisting += intr.filter(([k]) => k in be.intrusionM2).length;
    add('protectedRegions', !measurable ? 'unmeasurable' : intrBad.length ? 'fail' : 'pass', intrBad.map(([k]) => k.split('|')[1]!), { intrusions: intrBad.length });
  } else {
    // s4.5 protected regions: penetration > eps AND area > sliver; flat coverings never intrude; an unmoved protected object inside a protected region is a contradiction
    const pieces = buildPieces({ ...baseline, items: scene.items }, effectiveRoom(input.room, baseline), input.products);
    const rv = protectedRegionVerdict([...pieces].map(([id, p]) => ({ id, shape: p.shape, heightM: p.dims.height, flatCovering: isFlatCovering(p) })), c.protectedRegions, new Set(c.protectedObjectIds), new Set(moved));
    const ids2 = (xs: readonly RegionFinding[]) => xs.map((x) => x.itemId);
    for (const x of rv.contradictions) s45Extra.contradictions.push({ kind: x.kind, itemId: x.itemId, regionId: x.regionId, areaM2: x.areaM2, penetrationM: x.penetrationM });
    const detail = { intrusions: rv.intrusions.length, contradictions: rv.contradictions.length, uncertain: rv.uncertain.length };
    if (!measurable) add('protectedRegions', 'unmeasurable', [], detail);
    else if (rv.intrusions.length) add('protectedRegions', 'fail', ids2(rv.intrusions), detail);
    else if (rv.contradictions.length) add('protectedRegions', 'contradictory', ids2(rv.contradictions), detail);
    else if (rv.uncertain.length) add('protectedRegions', 'fail', ids2(rv.uncertain), detail, true);
    else add('protectedRegions', 'pass', [], detail);
  }

  // physical safety and opening access (s4.5: always absolute, a pre-existing hard violation stays ineligible)
  const absolute = mode === 'absolute' || s45;
  const unsafeBad = Object.entries(ce.unsafe).filter(([k, area]) => absolute || !(k in be.unsafe) || area > be.unsafe[k]! + 1e-6);
  const unsafePre = Object.keys(ce.unsafe).filter((k) => k in be.unsafe);
  preexisting += unsafePre.length;
  add('physicalSafety', !measurable ? 'unmeasurable' : unsafeBad.length ? 'fail' : 'pass', unsafeBad.flatMap(([k]) => k.split('|')[1]!.split(',').filter(Boolean)),
    { hardIssues: Object.keys(ce.unsafe).length, failing: unsafeBad.length, preexisting: unsafePre.length });
  const unreachBad = absolute ? ce.unreachable : ce.unreachable.filter((id) => !be.unreachable.includes(id));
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

  if (s45) {
    // requiredCirculation (HARD): analytic door-to-seat / door-to-bed routes at the required width (see policy/routes.ts)
    const rr = ce.requiredRoutes;
    if (!measurable || !rr) add('requiredCirculation', 'unmeasurable', [], { routes: -1 });
    else {
      s45Extra.routes = rr;
      const detail = { routes: rr.routes.length, failing: rr.routes.filter((r) => r.verdict === 'fail').length, uncertain: rr.routes.filter((r) => r.verdict === 'uncertain').length, requiredWidthM: c.requiredCirculationWidthM, ...(rr.noDestinations ? { noDestinations: 1, reason: rr.noDestinations.reason } : {}) };
      if (rr.outcome === 'pass') add('requiredCirculation', 'pass', [], detail);
      else if (rr.outcome === 'fail') add('requiredCirculation', 'fail', rr.failedItemIds, detail);
      else add('requiredCirculation', 'fail', rr.uncertainItemIds, detail, true);
    }
    // advisory (no-regression by issue identity and measured severity): functional floors and the rest of the S4.2 circulation analysis
    if (!ce.advisory || !be.advisory) add('advisory', 'unmeasurable');
    else {
      const adv = diffAdvisory(be.advisory, ce.advisory);
      s45Extra.advisory = adv;
      preexisting += adv.preexisting.length;
      add('advisory', adv.status === 'pass' ? 'pass' : 'fail', [], { introduced: adv.introduced.length, worsened: adv.worsened.length, preexisting: adv.preexisting.length, resolved: adv.resolved.length, unmeasured: adv.unmeasured.length });
    }
    return finish(preexisting);
  }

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

/** s4.5 helper for callers that need the check ids of a policy. */
export const checkIdsOf = (policy: VerifyPolicy | undefined): readonly CheckId[] => policy === 's4.5' ? CHECK_IDS_S45 : CHECK_IDS;
