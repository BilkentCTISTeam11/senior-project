/**
 * LV-8d §10.14: which frame top meshes the shell draws when recessed spots cut holes into the frame.
 *
 * - Legacy frame (the tops carry no `ring`): the hole plane `frame` replaces ALL tops with one mesh, exactly as before (a pinned,
 *   pre-existing flaw for a chamfer or FULL frame, not fixed here).
 * - Frame with a profile: a hole plane `frame:k` replaces ONLY the tops with ring `k` (once, at the first of them); every other band
 *   top keeps drawing, and the risers are never touched. The main ceiling plane stays uncut.
 *
 * Generic in the geometry type so it is testable without three.
 */
export interface FrameTopDraw<G> {
  key: string;
  geo: G;
  /** The index of the original top this entry stands for (the first one of a replaced ring). */
  index: number;
}

export function frameTopDraw<G>(tops: readonly { ring?: number }[], geos: readonly G[], holes: ReadonlyMap<string, G>): FrameTopDraw<G>[] {
  const legacy = holes.get('frame');
  if (legacy) return [{ key: 'ceiling-frame-top-holes', geo: legacy, index: 0 }];
  const out: FrameTopDraw<G>[] = [];
  const done = new Set<number>();
  geos.forEach((geo, index) => {
    const ring = tops[index]?.ring;
    const cut = ring === undefined ? undefined : holes.get(`frame:${ring}`);
    if (cut === undefined || ring === undefined) {
      out.push({ key: `ceiling-frame-top-${index}`, geo, index });
      return;
    }
    if (done.has(ring)) return;
    done.add(ring);
    out.push({ key: `ceiling-frame-top-hole-${ring}`, geo: cut, index });
  });
  return out;
}
