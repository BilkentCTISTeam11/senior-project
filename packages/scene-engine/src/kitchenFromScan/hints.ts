/** M9-1e-A §2 — where the sink goes: the scanned sink if there is one, else the inferred base cabinet. */
import type { RoomDocument } from '@keyif/scene-schema';
import type { RunGroup } from './group';
import type { ScanBox } from './scan';
import type { KitchenScanOptions } from './types';

export interface SinkChoice {
  /** The cabinet box that gets the sink module, with the scanned sink box if any. */
  hostBoxId?: string;
  sinkBoxId?: string;
  inferred: boolean;
}

/** Narrowest cabinet box that can hold a 0.60 m sink module once snapped. */
const SINK_MIN_BOX = 0.57;

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

export function chooseSink(
  groups: readonly RunGroup[],
  sinks: readonly ScanBox[],
  room: Pick<RoomDocument, 'openings'>,
  o: Pick<KitchenScanOptions, 'joinerGap'>,
): SinkChoice {
  const baseGroups = groups.filter((g) => g.kind === 'BASE');
  const hosts = baseGroups.flatMap((g) => g.boxes.filter((b) => b.role === 'cabinet' && b.box.width >= SINK_MIN_BOX));
  // A scanned sink: the cabinet on the same wall under its centre (or sharing the most length with it).
  const sink = sinks[0];
  if (sink) {
    const group = baseGroups.find((g) => g.wall === sink.wall);
    let best: { id: string; shared: number } | undefined;
    for (const b of group?.boxes ?? []) {
      if (b.role !== 'cabinet') continue;
      const shared = overlap(b.a, b.b, sink.a, sink.b);
      if (shared > 0 && (!best || shared > best.shared + 1e-9)) best = { id: b.box.id, shared };
    }
    return best ? { hostBoxId: best.id, sinkBoxId: sink.box.id, inferred: false } : { sinkBoxId: sink.box.id, inferred: false };
  }
  // No sink in the scan: beside a dishwasher, or in front of a window, whichever scores higher.
  let best: { id: string; score: number } | undefined;
  for (const h of hosts) {
    const group = baseGroups.find((g) => g.wall === h.wall)!;
    const nextToDishwasher = group.boxes.some((d) => d.role === 'dishwasher' && Math.max(h.a - d.b, d.a - h.b) <= o.joinerGap);
    const windowShare = Math.max(
      0,
      ...room.openings
        .filter((w) => w.wallIndex === h.wall && w.type === 'WINDOW')
        .map((w) => overlap(h.a, h.b, w.offset, w.offset + w.width) / (h.b - h.a)),
    );
    const score = (nextToDishwasher ? 1 : 0) + windowShare;
    if (score > 0 && (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && h.box.id < best.id))) best = { id: h.box.id, score };
  }
  return best ? { hostBoxId: best.id, inferred: true } : { inferred: true };
}
