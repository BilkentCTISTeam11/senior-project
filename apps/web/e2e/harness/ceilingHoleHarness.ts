/**
 * CV2-04g S2 test-only harness (served by the Vite dev server from this e2e folder, never part of the app bundle). It drives the
 * REAL adapter (`ceilingHolePolygons` + `buildCeilingHoleGeometry`) and the closed-can fixture in a real WebGL context with
 * unlit materials, so a pixel colour is exactly one object: the clear colour (magenta) can only be seen THROUGH the hole, i.e. a
 * leak. `variant` builds the negative controls: `nohole` (plane uncut), `nocan` (hole, no can), `nocap` (can without its top cap).
 */
import {
  Mesh,
  MeshBasicMaterial,
  DoubleSide,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { ceilingHolePolygons } from '@keyif/scene-engine';
import { buildCeilingHoleGeometry } from '../../src/editor/three/ceilingHoleGeometry';
import {
  CAN_COLORS,
  CAN_LIP,
  CAN_SIZES,
  closedCan,
} from '../../src/editor/three/closedCan.fixture';

export type Rgb = [number, number, number];
export interface HoleHarnessConfig {
  /** Index into CAN_SIZES (0 = Ø80, 1 = Ø100, 2 = Ø120). */
  size: number;
  variant: 'can' | 'nohole' | 'nocan' | 'nocap';
  /** Degrees off the ceiling normal (0 = straight up). */
  tilt: number;
  /** Camera azimuth around the spot, degrees (0 = from +x, 180 = from -x). */
  azimuth: number;
  /** The spot sits 4 cm beyond the 3 cm margin from the x = 0 wall edge instead of mid-room. */
  nearEdge?: boolean;
}
export interface HoleHarnessResult {
  leak: number;
  inside: number;
  centre: Rgb;
  ring: Rgb;
  ceiling: Rgb;
  /** Distinct colour classes seen inside the hole polygon. */
  classes: Record<string, number>;
  triangles: number;
}

const W = 480;
const H = 360;
const CLEAR = '#ff00ff';
const CEILING = '#7fa6c9';
const PLANE_Y = 2.7;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.setClearColor(CLEAR);
const gl = renderer.getContext();

const hex = (value: string): Rgb => {
  const n = parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const near = (a: Rgb, b: Rgb, tolerance = 14) =>
  Math.abs(a[0] - b[0]) <= tolerance &&
  Math.abs(a[1] - b[1]) <= tolerance &&
  Math.abs(a[2] - b[2]) <= tolerance;

function run(config: HoleHarnessConfig): HoleHarnessResult {
  const size = CAN_SIZES[config.size]!;
  const room: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  const hole = size.ring - CAN_LIP;
  const cx = config.nearEdge ? size.ring + 0.03 + 0.04 : 2;
  const cz = 1.5;
  const scene = new Scene();
  const feed = ceilingHolePolygons(
    { outline: room },
    config.variant === 'nohole' ? [] : [{ guestId: 'spot', cx, cz, radius: hole }],
  );
  const geometry = buildCeilingHoleGeometry(PLANE_Y, feed);
  scene.add(new Mesh(geometry, new MeshBasicMaterial({ color: CEILING, side: DoubleSide })));
  const can =
    config.variant === 'can' || config.variant === 'nocap'
      ? closedCan(size, { cap: config.variant !== 'nocap' })
      : null;
  if (can) {
    can.group.position.set(cx, PLANE_Y - can.flange, cz);
    scene.add(can.group);
  }
  const flange = size.height - size.depth;

  const camera = new PerspectiveCamera(18, W / H, 0.05, 40);
  const distance = 1.5;
  const tilt = (config.tilt * Math.PI) / 180;
  const az = (config.azimuth * Math.PI) / 180;
  // The camera looks at the lens (the hole centre, a little above the plane) from `distance` away at `tilt` off the normal.
  const target = new Vector3(cx, PLANE_Y + 0.005, cz);
  camera.position.set(
    cx + Math.sin(tilt) * Math.cos(az) * distance,
    PLANE_Y - Math.cos(tilt) * distance,
    cz + Math.sin(tilt) * Math.sin(az) * distance,
  );
  camera.up.set(0, 0, -1);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);

  const pixels = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const at = (px: number, py: number): Rgb => {
    const x = Math.max(0, Math.min(W - 1, Math.round(px)));
    const y = Math.max(0, Math.min(H - 1, Math.round(py)));
    const i = ((H - 1 - y) * W + x) * 4;
    return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
  };
  const project = (x: number, y: number, z: number): [number, number] => {
    const v = new Vector3(x, y, z).project(camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
  };

  // The hole polygon on the screen: every pixel inside it is seen through the hole.
  const polygon = (
    feed.holes[0]?.polygon ??
    Array.from(
      { length: 32 },
      (_, i) =>
        [
          cx + Math.cos((i / 32) * 2 * Math.PI) * hole,
          cz + Math.sin((i / 32) * 2 * Math.PI) * hole,
        ] as [number, number],
    )
  ).map(([x, z]) => project(x, PLANE_Y, z));
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  const inPolygon = (px: number, py: number) => {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [xi, yi] = polygon[i]!;
      const [xj, yj] = polygon[j]!;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const classes: Record<string, number> = {};
  const palette: [string, Rgb][] = [
    ['clear', hex(CLEAR)],
    ['ceiling', hex(CEILING)],
    ['ring', hex(CAN_COLORS.ring)],
    ['lens', hex(CAN_COLORS.lens)],
    ['reflector', hex(CAN_COLORS.reflector)],
    ['can', hex(CAN_COLORS.can)],
  ];
  let inside = 0;
  let leak = 0;
  // Inset the polygon by one pixel on every side: the 32-gon edge anti-aliases against the ceiling and is not a leak.
  for (let py = Math.floor(Math.min(...ys)); py <= Math.ceil(Math.max(...ys)); py++) {
    for (let px = Math.floor(Math.min(...xs)); px <= Math.ceil(Math.max(...xs)); px++) {
      if (!inPolygon(px + 0.5, py + 0.5)) continue;
      if (
        ![
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ].every(([dx, dy]) => inPolygon(px + 0.5 + dx!, py + 0.5 + dy!))
      )
        continue;
      inside++;
      const colour = at(px, py);
      const match = palette.find(([, c]) => near(colour, c, 10));
      classes[match?.[0] ?? 'other'] = (classes[match?.[0] ?? 'other'] ?? 0) + 1;
      if (match?.[0] === 'clear') leak++;
    }
  }
  const [lx, ly] = project(cx, PLANE_Y + flange + size.lensRise - flange, cz);
  const ringPoint = project(cx + size.ring * 0.93, PLANE_Y - flange, cz);
  const ceilingPoint = project(cx, PLANE_Y, cz + size.ring + 0.12);
  return {
    leak,
    inside,
    centre: at(lx, ly),
    ring: at(ringPoint[0], ringPoint[1]),
    ceiling: at(ceilingPoint[0], ceilingPoint[1]),
    classes,
    triangles: (geometry.getIndex()?.count ?? 0) / 3,
  };
}

declare global {
  interface Window {
    ceilingHoleHarness: { run: typeof run; webgl2: boolean; shaderErrors: string[] };
  }
}
const shaderErrors: string[] = [];
const originalError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  shaderErrors.push(args.map(String).join(' '));
  originalError(...args);
};
window.ceilingHoleHarness = { run, webgl2: gl instanceof WebGL2RenderingContext, shaderErrors };
