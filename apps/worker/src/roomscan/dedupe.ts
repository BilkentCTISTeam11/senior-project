import { createHash } from 'node:crypto';
import type { Lab } from '../room-match/core/colour.js';
import type { MeasuredBox } from './gen-align.js';
import { type GenView, rankGenViews, viewValue } from './gen-chain.js';
import type { DedupeThresholds } from './room-config.js';
import { similarity } from './similarity.js';

/**
 * RS-04 (PR-3): in-room dedupe. A room often holds several units of one product (4 dining chairs, 2 bedside lamps). They are grouped so
 * SAM 3D runs once per group (on the representative) and the generated mesh is copied to the other members, each aligned to its OWN box
 * and measured points (room-session.ts).
 *
 * Grouping is an automatic decision, and PR-2's benchmark showed the composite score cannot tell "same product" from "look-alike"
 * (out-of-catalogue look-alikes scored up to 0.97). So the composite score is NOT the gate. PR-2's `similarity()` is reused for its
 * components, and each one must pass on its own:
 *  - exact category (no cross-category compatibility);
 *  - raw image-embedding cosine >= minCos, in BOTH directions (min of the two), and only when both objects have embeddings (`similarity()`
 *    renormalises without them, which would group on size and category alone);
 *  - box size error <= maxDimErr (both directions, max);
 *  - colour distance <= maxColourDE when both objects have a colour.
 * Clustering is complete-linkage (an object joins a group only if it matches EVERY member), greedy in object-id order: deterministic and
 * free of single-linkage chaining (A~B, B~C but A!~C never ends in one group). The thresholds are provisional. A wrong group is caught
 * downstream by the per-member QA residual (the member leaves the group and gets its own call) and can be split by the user.
 */
export interface RoomObject {
  /** The scanned object's own id (room document). Never leaves the room: not in metrics, not in the cache. */
  id: string;
  category: string;
  box: MeasuredBox;
  /** GEN views (SAM 3D input candidates), as in the PR-2 chain. */
  views: readonly GenView[];
  /** L2-normalised crop embeddings (MATCH/GEN crops), injected: no model is loaded here. */
  embeddings: readonly Float32Array[];
  colourLab: Lab | null;
  /** Wall items keep their facing: no width/depth swap. */
  allowSwap?: boolean;
}

export interface PairEvidence {
  ok: boolean;
  cos: number | null;
  dimErr: number;
  colourDE: number | null;
  reason?: 'CATEGORY' | 'NO_EMBEDDING' | 'APPEARANCE' | 'DIMENSIONS' | 'COLOUR' | 'UNUSABLE_SIZE';
}

const exact = (a: string, b: string) => (a === b ? 1 : 0);

function oneWay(a: RoomObject, b: RoomObject) {
  return similarity(
    { embeddings: a.embeddings, dims: a.box.size, category: a.category, colourLab: a.colourLab, allowSwap: a.allowSwap ?? true },
    { productId: b.id, embeddings: b.embeddings, dims: b.box.size, category: b.category, colourLab: b.colourLab },
    { compat: exact },
  );
}

/** Whether two objects are units of the same product, with the evidence (both directions; every component must pass). */
export function pairEvidence(a: RoomObject, b: RoomObject, t: DedupeThresholds): PairEvidence {
  if (a.category !== b.category) return { ok: false, cos: null, dimErr: Infinity, colourDE: null, reason: 'CATEGORY' };
  const ab = oneWay(a, b);
  const ba = oneWay(b, a);
  if (!ab || !ba) return { ok: false, cos: null, dimErr: Infinity, colourDE: null, reason: 'UNUSABLE_SIZE' };
  const dimErr = Math.max(ab.components.dimensionErr, ba.components.dimensionErr);
  const colourDE = ab.components.colourDE;
  if (ab.components.appearanceCos === null || ba.components.appearanceCos === null) return { ok: false, cos: null, dimErr, colourDE, reason: 'NO_EMBEDDING' };
  const cos = Math.min(ab.components.appearanceCos, ba.components.appearanceCos);
  if (cos < t.minCos) return { ok: false, cos, dimErr, colourDE, reason: 'APPEARANCE' };
  if (dimErr > t.maxDimErr) return { ok: false, cos, dimErr, colourDE, reason: 'DIMENSIONS' };
  if (colourDE !== null && colourDE > t.maxColourDE) return { ok: false, cos, dimErr, colourDE, reason: 'COLOUR' };
  return { ok: true, cos, dimErr, colourDE };
}

export interface Cluster {
  /** Stable id: a hash of the sorted member ids (same members = same id across runs). */
  id: string;
  /** The member whose best GEN view is the best input (ties: more GEN views, then id). SAM 3D is called on it. */
  representativeId: string;
  /** Every member including the representative, in id order. */
  memberIds: string[];
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function clusterId(memberIds: readonly string[]): string {
  return `cl-${createHash('sha256').update([...memberIds].sort().join('\n')).digest('hex').slice(0, 12)}`;
}

function bestValue(o: RoomObject): number {
  const top = rankGenViews(o.views)[0];
  return top ? viewValue(top.meta) : 0;
}

export function pickRepresentative(members: readonly RoomObject[]): RoomObject {
  return [...members].sort((a, b) => bestValue(b) - bestValue(a) || rankGenViews(b.views).length - rankGenViews(a.views).length || byId(a, b))[0]!;
}

export function makeCluster(members: readonly RoomObject[]): Cluster {
  const ids = members.map((m) => m.id).sort();
  return { id: clusterId(ids), representativeId: pickRepresentative(members).id, memberIds: ids };
}

/** Complete-linkage greedy clustering in id order. `thresholds: false` (ROOMSCAN_DEDUPE=0) gives one cluster per object. */
export function clusterRoom(objects: readonly RoomObject[], thresholds: DedupeThresholds | false): Cluster[] {
  const ordered = [...objects].sort(byId);
  if (new Set(ordered.map((o) => o.id)).size !== ordered.length) throw new Error('object ids must be unique in a room');
  const groups: RoomObject[][] = [];
  for (const o of ordered) {
    let target: RoomObject[] | null = null;
    let targetCos = -Infinity;
    if (thresholds) {
      for (const g of groups) {
        let minCos = Infinity;
        let all = true;
        for (const m of g) {
          const ev = pairEvidence(o, m, thresholds);
          if (!ev.ok) { all = false; break; }
          minCos = Math.min(minCos, ev.cos!);
        }
        if (all && minCos > targetCos) { target = g; targetCos = minCos; }
      }
    }
    if (target) target.push(o);
    else groups.push([o]);
  }
  return groups.map(makeCluster);
}
