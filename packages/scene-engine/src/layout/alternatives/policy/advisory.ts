/**
 * ADVISORY checks of S4.5: the rest of the S4.2 circulation analysis (window approach, door-door, zone links, swing beyond the hard
 * policy, desks, seat fronts) and the functional floors (zones.separation, dining.chairFacing, dining.chairTucked, and any other
 * provisional ergonomic or aesthetic floor). They are judged by NO-REGRESSION on issue identity and measured severity:
 *   introduced = an issue identity the baseline did not have; worsened = a baseline issue whose severity grew by more than the tolerance;
 *   preexisting = still there, not worse (never reported as satisfied, never an improvement); resolved = in the baseline, gone now.
 * A candidate fails the advisory check when it introduces or worsens anything (a trade-off is reported and fails), or when the evidence
 * could not be measured.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../../../validation';
import { analyzeFunctionalZoning } from '../../functional-zoning/analysis';
import { evaluateRelationGraph } from '../../graph/evaluate';
import { excessOf } from '../../graph/measures';
import type { RelationGraph } from '../../graph/types';
import { S45 } from './constants';

export interface AdvisoryIssue { readonly id: string; readonly kind: 'floor' | 'circulation'; readonly ruleId: string; readonly unit: string; readonly severity: number }
export interface AdvisoryEvidence { readonly issues: Readonly<Record<string, AdvisoryIssue>>; readonly unmeasured: readonly string[] }
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function advisoryEvidenceOf(input: {
  readonly room: RoomDocument; readonly scene: SceneDocument; readonly effectiveRoomForGraph: RoomDocument; readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph; readonly widthM: number; readonly supersededItemIds: ReadonlySet<string>;
}): AdvisoryEvidence {
  const { room, scene, products, graph } = input;
  const issues: Record<string, AdvisoryIssue> = {};
  const unmeasured: string[] = [];
  try {
    const ev = evaluateRelationGraph(graph, scene, { room: input.effectiveRoomForGraph, products, mode: 'full', geometric: false, intendedSubjects: true });
    for (const v of ev.report.functional.violations) {
      if (v.severity !== 'floor') continue;
      const id = `floor:${v.ruleId}|${[...v.itemIds].sort(lex).join(',')}`;
      issues[id] = { id, kind: 'floor', ruleId: v.ruleId, unit: v.evidence.unit, severity: excessOf(v) };
    }
  } catch { unmeasured.push('floors'); }
  try {
    const zoning = analyzeFunctionalZoning({ room, scene, products, graph, options: { circulation: { widthM: input.widthM } } });
    const findings = [...zoning.circulation.openings.flatMap((o) => o.checks), ...zoning.circulation.connections.map((c) => c.finding)];
    if (findings.some((f) => f.status === 'unmeasurable' && f.reason === 'budget')) unmeasured.push('circulation');
    else {
      for (const o of zoning.circulation.openings) for (const f of o.checks) {
        if (f.status !== 'violated') continue;
        // identity of an opening finding = rule + opening + the sorted blocking item ids (swapping one blocker for another is introduced + resolved);
        // the severity is the blocker count, so adding a blocker to the same set is not possible without changing the identity: more blockers = a new issue
        const id = `circulation:${[f.ruleId, [...f.openingIds].sort(lex).join(','), [...(f.itemIds ?? [])].sort(lex).join(',')].join('|')}`;
        issues[id] = { id, kind: 'circulation', ruleId: f.ruleId, unit: f.measurement?.unit ?? 'count', severity: f.measurement?.value ?? 1 };
      }
      for (const c of zoning.circulation.connections) {
        const f = c.finding;
        if (f.status !== 'violated') continue;
        const doorEnd = c.from.kind === 'opening' || c.to.kind === 'opening';
        // door-to-seat / door-to-bed at the required width is the HARD requiredCirculation check, judged analytically, not by this raster
        if (doorEnd && f.itemIds.some((i) => input.supersededItemIds.has(i))) continue;
        const id = `circulation:${[f.ruleId, [...f.zoneIds].sort(lex).join(','), [...f.itemIds].sort(lex).join(','), [...f.openingIds].sort(lex).join(',')].join('|')}`;
        // severity: how far the widest connected sample width falls short of the required width (a narrower best route is worse)
        issues[id] = { id, kind: 'circulation', ruleId: f.ruleId, unit: 'm', severity: Math.max(0, c.requiredWidthM - (c.bottleneckM.connectedAtM ?? 0)) };
      }
    }
  } catch { unmeasured.push('circulation'); }
  return { issues, unmeasured: unmeasured.sort(lex) };
}

export interface AdvisoryEntry { readonly id: string; readonly kind: 'floor' | 'circulation'; readonly ruleId: string; readonly unit: string; readonly baseline?: number; readonly candidate?: number }
export interface AdvisoryReport {
  readonly status: 'pass' | 'fail';
  readonly preexisting: readonly AdvisoryEntry[];
  readonly resolved: readonly AdvisoryEntry[];
  readonly introduced: readonly AdvisoryEntry[];
  readonly worsened: readonly AdvisoryEntry[];
  /** Parts of the analysis that could not be measured (fail closed). */
  readonly unmeasured: readonly string[];
  /** Present when one issue is resolved and another introduced or worsened. */
  readonly tradeOff?: { readonly resolved: readonly string[]; readonly introducedOrWorsened: readonly string[] };
  readonly tolerance: Readonly<Record<string, number>>;
}

export function diffAdvisory(base: AdvisoryEvidence, cand: AdvisoryEvidence): AdvisoryReport {
  const preexisting: AdvisoryEntry[] = [], resolved: AdvisoryEntry[] = [], introduced: AdvisoryEntry[] = [], worsened: AdvisoryEntry[] = [];
  const entry = (b?: AdvisoryIssue, c?: AdvisoryIssue): AdvisoryEntry => {
    const x = (c ?? b)!;
    return { id: x.id, kind: x.kind, ruleId: x.ruleId, unit: x.unit, ...(b ? { baseline: b.severity } : {}), ...(c ? { candidate: c.severity } : {}) };
  };
  for (const id of Object.keys(cand.issues).sort(lex)) {
    const c = cand.issues[id]!, b = base.issues[id];
    if (!b) { introduced.push(entry(undefined, c)); continue; }
    const tol = S45.advisoryTolerance[c.unit] ?? 0;
    if (c.severity > b.severity + tol + 1e-12) worsened.push(entry(b, c)); else preexisting.push(entry(b, c));
  }
  for (const id of Object.keys(base.issues).sort(lex)) if (!(id in cand.issues)) resolved.push(entry(base.issues[id]));
  // an unmeasurable part of the candidate analysis hides issues; an unmeasurable baseline part makes "no regression" unprovable for that part
  const unmeasured = [...new Set([...cand.unmeasured, ...base.unmeasured])].sort(lex);
  const bad = introduced.length > 0 || worsened.length > 0 || unmeasured.length > 0;
  const tradeOff = resolved.length && (introduced.length || worsened.length)
    ? { resolved: resolved.map((e) => e.id), introducedOrWorsened: [...introduced, ...worsened].map((e) => e.id) } : undefined;
  return { status: bad ? 'fail' : 'pass', preexisting, resolved, introduced, worsened, unmeasured, ...(tradeOff ? { tradeOff } : {}), tolerance: S45.advisoryTolerance };
}
