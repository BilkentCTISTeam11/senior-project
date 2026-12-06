import { polygonDistance } from '../../geometry';
import { towardsDeg, type Piece } from '../graph/measures';
import { SPATIAL_KNOWLEDGE_V1 as K, spatialFinding, type SpatialFinding } from './knowledge';

export interface ConversationOptions {
  readonly maxAngleDeg?: number;
  /** Optional requested centre spacing. There is no default conversation distance threshold. */
  readonly maxCentreDistanceM?: number;
}
export interface ConversationEvidence {
  readonly zoneId: string;
  readonly seatIds: readonly string[];
  readonly pairs: readonly {
    readonly itemIds: readonly [string, string];
    readonly centreDistanceM: number;
    readonly edgeGapM: number;
    readonly anglesDeg: readonly [number, number];
  }[];
  readonly checks: readonly SpatialFinding[];
}

export function measureConversation(zoneId: string, seatIds: readonly string[], pieces: ReadonlyMap<string, Piece>,
  presentIds: ReadonlySet<string>, options: ConversationOptions): ConversationEvidence {
  const maxAngle = options.maxAngleDeg ?? K.defaults.conversationAngleDeg;
  const maxDistance = options.maxCentreDistanceM;
  if (!Number.isFinite(maxAngle) || maxAngle < 0 || maxAngle > 180 ||
    (maxDistance !== undefined && (!Number.isFinite(maxDistance) || maxDistance <= 0))) {
    throw new RangeError('Invalid conversation measurement limits');
  }
  const ids = [...new Set(seatIds)].filter((id) => presentIds.has(id)).sort();
  const seats = ids.map((id) => pieces.get(id));
  const base = { zoneIds: [zoneId] };
  if (seats.some((seat) => !seat) || seats.length < 2) {
    const missing = seats.some((seat) => !seat);
    const facing = spatialFinding({ ...base, ruleId: 'conversation:facing', itemIds: ids,
      evidence: missing ? 'missing' : 'geometry', status: missing ? 'unmeasurable' : 'not_applicable', reason: missing ? 'missing_geometry' : 'not_applicable' });
    return { zoneId, seatIds: ids, pairs: [], checks: [facing] };
  }
  const all = seats as Piece[];
  const pairs = all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => {
    const distance = Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]);
    if (distance <= 1e-6) return [];
    return [{ itemIds: [a.item.id, b.item.id] as const, centreDistanceM: distance,
      edgeGapM: polygonDistance(a.shape, b.shape), anglesDeg: [towardsDeg(a, b.c), towardsDeg(b, a.c)] as const }];
  }));
  const evidence = options.maxAngleDeg === undefined ? 'renoda_provisional' : 'caller_context';
  const checks = all.map((seat) => {
    const id = seat.item.id;
    const choices = pairs.filter((pair) => pair.itemIds.includes(id)).map((pair) => {
      const side = pair.itemIds[0] === id ? 0 : 1;
      return { angle: pair.anglesDeg[side], partner: pair.itemIds[1 - side]!, distance: pair.centreDistanceM };
    }).sort((a, b) => a.angle - b.angle || a.distance - b.distance || (a.partner < b.partner ? -1 : 1));
    const best = choices.find((choice) => maxDistance === undefined || choice.distance <= maxDistance) ?? choices[0];
    if (!best) return spatialFinding({ ...base, ruleId: 'conversation:facing', itemIds: [id],
      evidence: 'missing', status: 'unmeasurable', reason: 'missing_geometry' });
    return spatialFinding({ ...base, ruleId: 'conversation:facing', itemIds: [id, best.partner], evidence,
      status: best.angle <= maxAngle + 1e-6 ? 'satisfied' : 'violated',
      measurement: { unit: 'deg', value: best.angle }, limit: { kind: 'max', value: maxAngle } });
  });
  for (const pair of pairs) {
    const value = maxDistance === undefined ? pair.edgeGapM : pair.centreDistanceM;
    checks.push(spatialFinding({ ...base, ruleId: 'conversation:spacing', itemIds: pair.itemIds,
      evidence: maxDistance === undefined ? 'geometry' : 'caller_context',
      status: maxDistance === undefined ? 'observed' : value <= maxDistance + 1e-6 ? 'satisfied' : 'violated',
      measurement: { unit: 'm', value }, ...(maxDistance === undefined ? {} : { limit: { kind: 'max', value: maxDistance } }) }));
  }
  // The undirected peer graph admits asymmetry and more than one conversation cluster.
  const neighbours = new Map(ids.map((id) => [id, [] as string[]]));
  for (const { itemIds: [first, second], anglesDeg, centreDistanceM } of pairs) {
    if (Math.max(...anglesDeg) > maxAngle + 1e-6 || (maxDistance !== undefined && centreDistanceM > maxDistance + 1e-6)) continue;
    neighbours.get(first)!.push(second);
    neighbours.get(second)!.push(first);
  }
  const seen = new Set<string>();
  let groups = 0;
  for (const id of ids) {
    if (seen.has(id)) continue;
    groups++;
    const pending = [id];
    seen.add(id);
    for (const next of pending) for (const peer of neighbours.get(next)!) if (!seen.has(peer)) {
      seen.add(peer);
      pending.push(peer);
    }
  }
  checks.push(spatialFinding({ ...base, ruleId: 'conversation:coherence', itemIds: ids, evidence,
    status: pairs.length === 0 ? 'unmeasurable' : 'observed', ...(pairs.length === 0 ? { reason: 'missing_geometry' }
      : { measurement: { unit: 'count', value: groups } }) }));
  return { zoneId, seatIds: ids, pairs, checks };
}
