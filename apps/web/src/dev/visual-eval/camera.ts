// Preregistration section 7 (display invariants). Pure functions of the room polygon, so every layout of a room sees the same camera.
export type EvalView = 'persp' | 'top';
export type ViewSpec =
  | { kind: 'persp'; fov: number; eye: [number, number, number]; target: [number, number, number] }
  | { kind: 'top'; zoom: number; eye: [number, number, number]; target: [number, number, number] };

/** Area centroid of a simple polygon. */
export function polygonCentroid(poly: readonly (readonly [number, number])[]): [number, number] {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i]!, [x1, z1] = poly[(i + 1) % poly.length]!;
    const f = x0 * z1 - x1 * z0;
    a += f; cx += (x0 + x1) * f; cz += (z0 + z1) * f;
  }
  return a === 0 ? [poly[0]![0], poly[0]![1]] : [cx / (3 * a), cz / (3 * a)];
}

export function viewFor(poly: readonly (readonly [number, number])[], view: EvalView, width: number, height: number): ViewSpec {
  const [cx, cz] = polygonCentroid(poly);
  if (view === 'persp') {
    // Eye on the ray from the centroid to the farthest vertex (lowest index on ties), 0.9 of the way, height 2.4 m; looks at the centroid at 0.6 m.
    let best = 0, bd = -1;
    poly.forEach(([x, z], i) => { const d = (x - cx) ** 2 + (z - cz) ** 2; if (d > bd + 1e-12) { bd = d; best = i; } });
    const [vx, vz] = poly[best]!;
    return { kind: 'persp', fov: 50, eye: [cx + 0.9 * (vx - cx), 2.4, cz + 0.9 * (vz - cz)], target: [cx, 0.6, cz] };
  }
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const bw = (maxX - minX) * 1.1, bh = (maxZ - minZ) * 1.1; // 5 percent margin on each side
  const mx = (minX + maxX) / 2, mz = (minZ + maxZ) / 2;
  return { kind: 'top', zoom: Math.min(width / bw, height / bh), eye: [mx, 30, mz], target: [mx, 0, mz] };
}

/** One fixed palette keyed by product category slug; never by algorithm or side. */
const PALETTE: Record<string, string> = {
  kanepe: '#4f7cac', berjer: '#6f9fd0', sehpa: '#d19a42', hali: '#9fb58a', 'tv-unitesi': '#444b57', kitaplik: '#8c6a4a', lambader: '#e6d36a',
  yatak: '#b06a7a', komodin: '#c98e9a', gardirop: '#7a5c99', 'yemek-masasi': '#c4783c', sandalye: '#e0a97a', 'calisma-masasi': '#3f8f8a', 'calisma-koltugu': '#6cc0b8',
};
export const categoryColor = (slug: string): string => PALETTE[slug] ?? '#9a9a9a';
export const PALETTE_ENTRIES = PALETTE;
