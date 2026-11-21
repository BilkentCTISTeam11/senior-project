import type { Vec2 } from '@keyif/scene-schema';

/**
 * Screen <-> room metres for the plan SVG. The plan's viewBox is in metres, `preserveAspectRatio="xMidYMid meet"` and the SVG
 * has CSS padding, so the exact mapping is `getScreenCTM()` (it knows the padding). Where that is missing (jsdom) the mapping
 * is computed from the element's rect and its viewBox, which is what tests stub. `metresPerPx` is recomputed from it per
 * frame, so the 12 px snap tolerance and the 44 px handles follow the zoom (spec §1.5, never the metre constant).
 */
export interface PlanMapper {
  toRoom: (clientX: number, clientY: number) => Vec2;
  toScreen: (p: Vec2) => { x: number; y: number };
  metresPerPx: number;
}

const FALLBACK: PlanMapper = { toRoom: (x, y) => [x, y], toScreen: (p) => ({ x: p[0], y: p[1] }), metresPerPx: 0.01 };

export function planMapper(svg: SVGSVGElement | null | undefined): PlanMapper {
  if (!svg) return FALLBACK;
  const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
  if (ctm && Number.isFinite(ctm.a) && ctm.a !== 0 && Number.isFinite(ctm.d) && ctm.d !== 0) {
    const { a, d, e, f } = ctm;
    return {
      toRoom: (x, y) => [(x - e) / a, (y - f) / d],
      toScreen: (p) => ({ x: p[0] * a + e, y: p[1] * d + f }),
      metresPerPx: 1 / Math.abs(a),
    };
  }
  const box = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const rect = svg.getBoundingClientRect();
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || !(box[2]! > 0) || !(box[3]! > 0) || !(rect.width > 0) || !(rect.height > 0)) return FALLBACK;
  const [vx, vy, vw, vh] = box as [number, number, number, number];
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const ox = rect.left + (rect.width - vw * scale) / 2;
  const oy = rect.top + (rect.height - vh * scale) / 2;
  return {
    toRoom: (x, y) => [vx + (x - ox) / scale, vy + (y - oy) / scale],
    toScreen: (p) => ({ x: ox + (p[0] - vx) * scale, y: oy + (p[1] - vy) * scale }),
    metresPerPx: 1 / scale,
  };
}
