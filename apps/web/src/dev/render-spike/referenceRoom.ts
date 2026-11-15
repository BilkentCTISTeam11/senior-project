import { extrudeRoom, type MeshData } from '@keyif/scene-engine';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  PerspectiveCamera,
  RGBAFormat,
  SpotLight,
  Vector3,
} from 'three';
import { spotCandela } from './photometry';

/**
 * 8i-1a spike: the reference room, 5 x 4 x 2.7 m, one window, six ceiling spots and two box "furniture" pieces. Built from the
 * engine's `extrudeRoom`, so the shell is the editor's own geometry. A fresh, fully independent object graph is built on every call
 * (geometry, materials, lights and spot targets), which is how the tracer gets "a clone": nothing is shared with the live stand-in.
 */

export const ROOM_W = 5;
export const ROOM_D = 4;
export const ROOM_H = 2.7;
export const SPOT_COUNT = 6;
export const SPOT_LUMENS = 700;
export const SPOT_FULL_ANGLE_DEG = 60;

const ROOM_DOC = {
  floorPolygon: [
    [0, 0],
    [ROOM_W, 0],
    [ROOM_W, ROOM_D],
    [0, ROOM_D],
  ] as [number, number][],
  ceilingHeight: ROOM_H,
  openings: [
    {
      id: 'window-1',
      wallIndex: 0,
      type: 'WINDOW' as const,
      width: 1.6,
      height: 1.2,
      sillHeight: 0.9,
      offset: 1.5,
      swing: 'NONE' as const,
    },
  ],
};

function toGeometry(mesh: MeshData): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(mesh.positions.slice(), 3));
  g.setAttribute('normal', new BufferAttribute(mesh.normals.slice(), 3));
  g.setAttribute('uv', new BufferAttribute(mesh.uvs.slice(), 2));
  g.setIndex(new BufferAttribute(mesh.indices.slice(), 1));
  return g;
}

/** A dusk sky as a small half-float equirect (top row = zenith), about 40 to 90 nit: lamps matter, the window only fills. */
export function buildSkyTexture(): DataTexture {
  const w = 128;
  const h = 64;
  const data = new Uint16Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1); // 0 zenith .. 1 nadir
    const up = Math.max(0, 1 - t * 2); // 1 at zenith, 0 at the horizon
    const below = t > 0.5;
    const lum = below ? 8 : 90 - 50 * up;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = DataUtils.toHalfFloat(lum * (below ? 1 : 0.85 + 0.15 * (1 - up)));
      data[i + 1] = DataUtils.toHalfFloat(lum * (below ? 1 : 0.92));
      data[i + 2] = DataUtils.toHalfFloat(lum * (below ? 1 : 1.1));
      data[i + 3] = DataUtils.toHalfFloat(1);
    }
  }
  const tex = new DataTexture(data, w, h, RGBAFormat, HalfFloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = NoColorSpace;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** The camera used for the tracer render and as the stand-in's pivot start: inside the room, looking at the window wall. */
export function referenceCameraPose(): { position: Vector3; target: Vector3 } {
  return { position: new Vector3(4.6, 1.5, 3.7), target: new Vector3(2.3, 1.1, 0.4) };
}

export function makeReferenceCamera(aspect: number): PerspectiveCamera {
  const cam = new PerspectiveCamera(62, aspect, 0.05, 50);
  const pose = referenceCameraPose();
  cam.position.copy(pose.position);
  cam.lookAt(pose.target);
  cam.updateMatrixWorld(true);
  return cam;
}

export interface RoomOptions {
  /** Cast shadows from two of the spots (the stand-in only, to resemble the editor's load; the tracer ignores it). */
  shadows?: boolean;
}

/** Spot light intensity in candela for a uniform cone, the unit the tracer reads from `intensity` (see the calibration step). */
export const SPOT_CANDELA = spotCandela(SPOT_LUMENS, SPOT_FULL_ANGLE_DEG);

export function buildReferenceRoom(options: RoomOptions = {}): Group {
  const root = new Group();
  const geo = extrudeRoom(ROOM_DOC);

  const wall = new MeshStandardMaterial({ color: '#e6dfd3', roughness: 0.92, metalness: 0 });
  const floor = new MeshStandardMaterial({ color: '#a97c50', roughness: 0.55, metalness: 0 });
  const ceiling = new MeshStandardMaterial({ color: '#f1f1ee', roughness: 0.95, metalness: 0 });
  const shell = new MeshStandardMaterial({ color: '#8d877d', roughness: 1, metalness: 0 });

  const add = (mesh: MeshData | undefined, material: MeshStandardMaterial) => {
    if (!mesh || mesh.indices.length === 0) return;
    const m = new Mesh(toGeometry(mesh), material);
    m.receiveShadow = true;
    root.add(m);
  };

  add(geo.floor, floor);
  add(geo.ceiling, ceiling);
  for (const w of geo.walls) {
    add(w, wall); // inner face
    add(w.reveals, wall);
    add(w.outer, shell);
    add(w.cap, shell);
    add(w.startCap, shell);
    add(w.endCap, shell);
  }
  // Closing the slab and the corners keeps the shell light-tight: daylight reaches the room only through the window hole.
  add(geo.floorBottom, shell);
  add(geo.floorEdge, shell);
  add(geo.ceilingTop, shell);
  add(geo.ceilingEdge, shell);
  for (const b of geo.floorBands) {
    add(b.mesh, shell);
    add(b.side, shell);
  }
  for (const b of geo.roofBands) {
    add(b.mesh, shell);
    add(b.side, shell);
  }
  for (const c of geo.corners) {
    add(c.prev, shell);
    add(c.next, shell);
    add(c.roof, shell);
    add(c.roofPrevSide, shell);
    add(c.roofNextSide, shell);
    add(c.floor, shell);
    add(c.floorPrevSide, shell);
    add(c.floorNextSide, shell);
  }

  // "Furniture": a sofa-like block and a low table.
  const sofa = new Mesh(new BoxGeometry(2, 0.8, 0.85), new MeshStandardMaterial({ color: '#4b6a93', roughness: 0.85, metalness: 0 }));
  sofa.position.set(1.7, 0.4, 3.45);
  const table = new Mesh(new BoxGeometry(1.1, 0.42, 0.65), new MeshStandardMaterial({ color: '#8a5a32', roughness: 0.5, metalness: 0 }));
  table.position.set(2.9, 0.21, 2.2);
  for (const piece of [sofa, table]) {
    piece.castShadow = Boolean(options.shadows);
    piece.receiveShadow = true;
    root.add(piece);
  }

  // Six recessed ceiling spots in a 3 x 2 grid, aimed straight down. Candela from lumens (uniform cone), see photometry.ts.
  const xs = [1.25, 2.5, 3.75];
  const zs = [1.3, 2.7];
  let k = 0;
  for (const z of zs) {
    for (const x of xs) {
      const spot = new SpotLight('#fff1dc', SPOT_CANDELA, 0, (SPOT_FULL_ANGLE_DEG / 2) * (Math.PI / 180), 0.25, 2);
      spot.position.set(x, ROOM_H - 0.03, z);
      spot.target.position.set(x, 0, z);
      spot.castShadow = Boolean(options.shadows) && k < 2;
      if (spot.castShadow) spot.shadow.mapSize.set(1024, 1024);
      root.add(spot);
      root.add(spot.target); // the tracer reads target.matrixWorld, so it has to live in the graph
      k++;
    }
  }
  return root;
}

/** Releases the GPU-side resources of a graph built by `buildReferenceRoom` (geometry and materials; textures are not used on it). */
export function disposeGraph(root: Group): void {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh) {
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
  });
}
