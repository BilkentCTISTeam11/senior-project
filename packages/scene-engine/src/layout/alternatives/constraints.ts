/**
 * The trusted constraint contract of a candidate layout. It is built by the server or taken from an explicit user instruction, and
 * is never derived from a preference profile: preferences rank alternatives, constraints decide which candidates may exist at all.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { hashOf } from '../graph/hash';

export type ConstraintSource = 'user' | 'server';
export interface ProtectedRegion { readonly id: string; readonly polygon: readonly Vec2[] }
export interface CarriedPair { readonly hostId: string; readonly childId: string }
export type MandatoryRequirement =
  | { readonly id: string; readonly kind: 'present'; readonly itemId: string }
  | { readonly id: string; readonly kind: 'pose'; readonly itemId: string; readonly x: number; readonly z: number; readonly toleranceM: number }
  | { readonly id: string; readonly kind: 'near'; readonly itemId: string; readonly targetId: string; readonly maxGapM: number };

/** S4.5 explicit route requirement: from a door (a given one, or every door) or from any door, to an item, every seat or every bed, at a clear width. */
export type RouteSource = { readonly kind: 'door'; readonly openingId?: string } | { readonly kind: 'anyDoor' };
export type RouteTarget = { readonly kind: 'item'; readonly itemId: string } | { readonly kind: 'seats' } | { readonly kind: 'beds' };
export interface RequiredRoute { readonly from: RouteSource; readonly to: RouteTarget; readonly widthM: number }

export interface CandidateConstraints {
  /** Only a person's explicit instruction or the server may author constraints. Preference data never can. */
  readonly source: ConstraintSource;
  /** The design revision the candidate was derived from (opaque to the engine; the server compares it with the live revision). */
  readonly baseRevision: string;
  /** `poseHashOf(baseline)` at the time the constraints were issued. */
  readonly baselineFingerprint: string;
  readonly protectedObjectIds: readonly string[];
  readonly protectedRegions: readonly ProtectedRegion[];
  /** Ids that may change pose. Children of a moved scoped host may travel with it. */
  readonly movementScopeIds: readonly string[];
  readonly mandatory: readonly MandatoryRequirement[];
  /**
   * Optional, trusted: an explicitly declared child that must keep its rigid relation to its host (moved and rotated together within the
   * carried tolerance). A host moved without the child, or the child moved without its host, fails the `carried` check. Scene links
   * (`parentItemId`, `slot.hostItemId`) keep their existing behaviour. Ids must exist in the baseline (checked by the verifier's identity check).
   */
  readonly carried?: readonly CarriedPair[];
  /** Required clear route width (m) for the circulation check. */
  readonly requiredCirculationWidthM: number;
  /**
   * Optional (S4.5 policy only; ignored by the s4.4 policy). Explicit hard routes. When absent, the s4.5 default destination set is
   * every door to every seat and every bed (any side) at `requiredCirculationWidthM` (assumption A1, adjudication/protocol.md 2.2).
   */
  readonly requiredRoutes?: readonly RequiredRoute[];
}

export type ConstraintIssueCode = 'bad_source' | 'bad_type' | 'duplicate_id' | 'bad_number' | 'bad_polygon' | 'preference_data' | 'unknown_field' | 'carried_cycle' | 'bad_route';
export interface ConstraintIssue { readonly path: string; readonly code: ConstraintIssueCode }

const FIELDS = new Set(['source', 'baseRevision', 'baselineFingerprint', 'protectedObjectIds', 'protectedRegions', 'movementScopeIds', 'mandatory', 'carried', 'requiredCirculationWidthM', 'requiredRoutes']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');

/** Structural validation; on success returns a frozen deep COPY (never the caller's object). A caller must pass server- or user-authored data only; this rejects anything that looks like preference data. */
export function validateConstraints(raw: unknown): { readonly ok: true; readonly constraints: CandidateConstraints } | { readonly ok: false; readonly issues: readonly ConstraintIssue[] } {
  const issues: ConstraintIssue[] = [];
  if (!isRecord(raw)) return { ok: false, issues: [{ path: '', code: 'bad_type' }] };
  for (const key of Object.keys(raw)) {
    if (key === 'version' || key === 'ownerId' || key === 'revision' || key === 'balance' || key === 'activityPriorities') issues.push({ path: key, code: 'preference_data' });
    else if (!FIELDS.has(key)) issues.push({ path: key, code: 'unknown_field' });
  }
  if (raw.source !== 'user' && raw.source !== 'server') issues.push({ path: 'source', code: 'bad_source' });
  for (const key of ['baseRevision', 'baselineFingerprint'] as const) if (typeof raw[key] !== 'string' || raw[key] === '') issues.push({ path: key, code: 'bad_type' });
  for (const key of ['protectedObjectIds', 'movementScopeIds'] as const) {
    const v = raw[key];
    if (!strings(v)) issues.push({ path: key, code: 'bad_type' });
    else if (new Set(v).size !== v.length) issues.push({ path: key, code: 'duplicate_id' });
  }
  const width = raw.requiredCirculationWidthM;
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > 5) issues.push({ path: 'requiredCirculationWidthM', code: 'bad_number' });
  if (!Array.isArray(raw.protectedRegions)) issues.push({ path: 'protectedRegions', code: 'bad_type' });
  else raw.protectedRegions.forEach((r, i) => {
    const ok = isRecord(r) && typeof r.id === 'string' && Array.isArray(r.polygon) && r.polygon.length >= 3
      && r.polygon.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n)));
    if (!ok) issues.push({ path: `protectedRegions.${i}`, code: 'bad_polygon' });
  });
  if (!Array.isArray(raw.mandatory)) issues.push({ path: 'mandatory', code: 'bad_type' });
  else {
    const ids = new Set<string>();
    raw.mandatory.forEach((m, i) => {
      if (!isRecord(m) || typeof m.id !== 'string' || typeof m.itemId !== 'string' || !['present', 'pose', 'near'].includes(m.kind as string)) { issues.push({ path: `mandatory.${i}`, code: 'bad_type' }); return; }
      if (ids.has(m.id)) issues.push({ path: `mandatory.${i}`, code: 'duplicate_id' });
      ids.add(m.id);
      const nums = m.kind === 'pose' ? [m.x, m.z, m.toleranceM] : m.kind === 'near' ? [m.maxGapM] : [];
      if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n)) || (m.kind === 'near' && typeof m.targetId !== 'string')) issues.push({ path: `mandatory.${i}`, code: 'bad_number' });
    });
  }
  if (raw.carried !== undefined) {
    if (!Array.isArray(raw.carried)) issues.push({ path: 'carried', code: 'bad_type' });
    else {
      const seen = new Set<string>(), up = new Map<string, string[]>();
      raw.carried.forEach((p, i) => {
        if (!isRecord(p) || typeof p.hostId !== 'string' || typeof p.childId !== 'string' || p.hostId === '' || p.childId === '') { issues.push({ path: `carried.${i}`, code: 'bad_type' }); return; }
        const k = `${p.hostId}\u0000${p.childId}`;
        if (p.hostId === p.childId) issues.push({ path: `carried.${i}`, code: 'carried_cycle' });
        else if (seen.has(k)) issues.push({ path: `carried.${i}`, code: 'duplicate_id' });
        seen.add(k);
        up.set(p.childId, [...(up.get(p.childId) ?? []), p.hostId]);
      });
      // a cycle is a chain of hosts that leads back to the child
      const cyclic = (start: string) => { const stack = [...(up.get(start) ?? [])], vis = new Set<string>(); while (stack.length) { const h = stack.pop()!; if (h === start) return true; if (vis.has(h)) continue; vis.add(h); stack.push(...(up.get(h) ?? [])); } return false; };
      if ([...up.keys()].some(cyclic)) issues.push({ path: 'carried', code: 'carried_cycle' });
    }
  }
  if (raw.requiredRoutes !== undefined) {
    if (!Array.isArray(raw.requiredRoutes)) issues.push({ path: 'requiredRoutes', code: 'bad_type' });
    // an explicit empty list would demand nothing and pass silently: omit the field for the default rule instead
    else if (raw.requiredRoutes.length === 0) issues.push({ path: 'requiredRoutes', code: 'bad_route' });
    else raw.requiredRoutes.forEach((r, i) => {
      const from = isRecord(r) ? r.from : undefined, to = isRecord(r) ? r.to : undefined;
      const fromOk = isRecord(from) && ((from.kind === 'door' && (from.openingId === undefined || (typeof from.openingId === 'string' && from.openingId !== ''))) || from.kind === 'anyDoor')
        && Object.keys(from).every((k) => k === 'kind' || (from.kind === 'door' && k === 'openingId'));
      const toOk = isRecord(to) && ((to.kind === 'item' && typeof to.itemId === 'string' && to.itemId !== '') || to.kind === 'seats' || to.kind === 'beds')
        && Object.keys(to).every((k) => k === 'kind' || (to.kind === 'item' && k === 'itemId'));
      if (!isRecord(r) || !fromOk || !toOk || Object.keys(r).some((k) => k !== 'from' && k !== 'to' && k !== 'widthM')) issues.push({ path: `requiredRoutes.${i}`, code: 'bad_route' });
      else if (typeof r.widthM !== 'number' || !Number.isFinite(r.widthM) || r.widthM <= 0 || r.widthM > 5) issues.push({ path: `requiredRoutes.${i}.widthM`, code: 'bad_number' });
    });
  }
  return issues.length ? { ok: false, issues } : { ok: true, constraints: deepFreeze(JSON.parse(JSON.stringify(raw)) as CandidateConstraints) };
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
}

export const constraintsHash = (c: CandidateConstraints): string => hashOf(c);
