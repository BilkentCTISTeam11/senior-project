/**
 * OC-12 "Modeli döndür" (the card's preview; "Gerçek ölçekte önizle" before §22.3 W1.4): the fitted model the skeleton
 * route returns with `?model=glb`, read here without any 3D library. The app has no GLB viewer, and AR Quick Look takes USDZ only. The model is a few hundred
 * flat-shaded primitives (boxes and tubes), so a flat-shaded orthographic drawing that turns under the finger is enough.
 * Pure: `parseGlb` reads the binary glTF 2.0; `projectMesh` gives the polygons `GlbPreview.tsx` draws with SVG.
 */

export class GlbError extends Error {
  constructor(readonly code: 'INVALID' | 'EMPTY' | 'TOO_LARGE') { super(code); this.name = 'GlbError'; }
}

export interface GlbMesh {
  /** World positions, 3 per vertex. */
  positions: Float32Array;
  /** Triangles: 3 vertex indices each. */
  triangles: Uint32Array;
  /** Per triangle: the material's base colour as sRGB 0–255 [r, g, b]. */
  colours: Uint8Array;
  /** The model's size in metres (x width, y height, z depth). */
  size: { width: number; height: number; depth: number };
}

/** A preview model is at most this large (the route's GLBs are tens of kB). */
export const GLB_MAX_BYTES = 8 * 1024 * 1024;
export const GLB_MAX_TRIANGLES = 50_000;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Base64 → bytes (no Buffer in React Native). Throws GlbError INVALID on a malformed string. */
export function base64Bytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  if (clean.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(clean)) throw new GlbError('INVALID');
  const map = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (map.indexOf(clean[i]!) << 18) | (map.indexOf(clean[i + 1]!) << 12) | ((map.indexOf(clean[i + 2]!) & 63) << 6) | (map.indexOf(clean[i + 3]!) & 63);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

type Mat = number[];
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}
function nodeMatrix(node: Json): Mat {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix as number[];
  const [tx, ty, tz] = Array.isArray(node.translation) ? (node.translation as number[]) : [0, 0, 0];
  const [qx, qy, qz, qw] = Array.isArray(node.rotation) ? (node.rotation as number[]) : [0, 0, 0, 1];
  const [sx, sy, sz] = Array.isArray(node.scale) ? (node.scale as number[]) : [1, 1, 1];
  const r = [
    1 - 2 * (qy! * qy! + qz! * qz!), 2 * (qx! * qy! + qz! * qw!), 2 * (qx! * qz! - qy! * qw!),
    2 * (qx! * qy! - qz! * qw!), 1 - 2 * (qx! * qx! + qz! * qz!), 2 * (qy! * qz! + qx! * qw!),
    2 * (qx! * qz! + qy! * qw!), 2 * (qy! * qz! - qx! * qw!), 1 - 2 * (qx! * qx! + qy! * qy!),
  ];
  return [r[0]! * sx!, r[1]! * sx!, r[2]! * sx!, 0, r[3]! * sy!, r[4]! * sy!, r[5]! * sy!, 0, r[6]! * sz!, r[7]! * sz!, r[8]! * sz!, 0, tx!, ty!, tz!, 1];
}

const COMPONENTS: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
const toByte = (linear: number) => Math.round(255 * Math.min(1, Math.max(0, linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055)));

/** The binary glTF 2.0 as one world-space triangle mesh. Throws GlbError: INVALID (not a GLB), EMPTY (no triangle), TOO_LARGE. */
export function parseGlb(bytes: Uint8Array): GlbMesh {
  if (bytes.byteLength > GLB_MAX_BYTES) throw new GlbError('TOO_LARGE');
  if (bytes.byteLength < 20) throw new GlbError(bytes.byteLength === 0 ? 'EMPTY' : 'INVALID');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength) throw new GlbError('INVALID');
  let json: Json | null = null;
  let bin: Uint8Array | null = null;
  for (let at = 12; at + 8 <= bytes.byteLength;) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    if (at + 8 + length > bytes.byteLength) throw new GlbError('INVALID');
    const chunk = bytes.subarray(at + 8, at + 8 + length);
    if (type === 0x4e4f534a) {
      try { const parsed: unknown = JSON.parse(new TextDecoder().decode(chunk)); json = isRecord(parsed) ? parsed : null; } catch { throw new GlbError('INVALID'); }
    } else if (type === 0x004e4942) bin = chunk;
    at += 8 + length;
  }
  if (!json) throw new GlbError('INVALID');
  const accessors = Array.isArray(json.accessors) ? (json.accessors as Json[]) : [];
  const views = Array.isArray(json.bufferViews) ? (json.bufferViews as Json[]) : [];
  const meshes = Array.isArray(json.meshes) ? (json.meshes as Json[]) : [];
  const nodes = Array.isArray(json.nodes) ? (json.nodes as Json[]) : [];
  const materials = Array.isArray(json.materials) ? (json.materials as Json[]) : [];
  const read = (index: unknown): { count: number; size: number; get(i: number, c: number): number } => {
    const accessor = typeof index === 'number' ? accessors[index] : undefined;
    const bufferView = accessor && typeof accessor.bufferView === 'number' ? views[accessor.bufferView] : undefined;
    const kind = accessor ? COMPONENTS[accessor.componentType as number] : undefined;
    const size = accessor ? ({ SCALAR: 1, VEC3: 3 } as Record<string, number>)[accessor.type as string] : undefined;
    if (!bin || !accessor || !bufferView || !kind || !size || typeof accessor.count !== 'number') throw new GlbError('INVALID');
    const offset = ((bufferView.byteOffset as number) ?? 0) + ((accessor.byteOffset as number) ?? 0);
    const stride = (bufferView.byteStride as number) || kind * size;
    if (offset + stride * (accessor.count - 1) + kind * size > bin.byteLength) throw new GlbError('INVALID');
    const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const type = accessor.componentType as number;
    return {
      count: accessor.count, size,
      get: (i, c) => {
        const p = offset + i * stride + c * kind;
        return type === 5126 ? data.getFloat32(p, true) : type === 5125 ? data.getUint32(p, true) : type === 5123 ? data.getUint16(p, true) : data.getUint8(p);
      },
    };
  };
  const positions: number[] = [];
  const triangles: number[] = [];
  const colours: number[] = [];
  const visit = (index: number, parent: Mat, depth: number) => {
    const node = nodes[index];
    if (!node || depth > 32) return;
    const world = multiply(parent, nodeMatrix(node));
    const mesh = typeof node.mesh === 'number' ? meshes[node.mesh] : undefined;
    for (const primitive of (mesh && Array.isArray(mesh.primitives) ? mesh.primitives : []) as Json[]) {
      if ((primitive.mode ?? 4) !== 4 || !isRecord(primitive.attributes)) continue;
      const position = read(primitive.attributes.POSITION);
      const base = positions.length / 3;
      for (let i = 0; i < position.count; i++) {
        const x = position.get(i, 0), y = position.get(i, 1), z = position.get(i, 2);
        positions.push(world[0]! * x + world[4]! * y + world[8]! * z + world[12]!, world[1]! * x + world[5]! * y + world[9]! * z + world[13]!, world[2]! * x + world[6]! * y + world[10]! * z + world[14]!);
      }
      const indices = primitive.indices === undefined ? null : read(primitive.indices);
      const count = indices ? indices.count : position.count;
      const material = typeof primitive.material === 'number' ? materials[primitive.material] : undefined;
      const factor = isRecord(material?.pbrMetallicRoughness) && Array.isArray(material.pbrMetallicRoughness.baseColorFactor) ? (material.pbrMetallicRoughness.baseColorFactor as number[]) : [0.8, 0.8, 0.8];
      for (let t = 0; t + 2 < count; t += 3) {
        for (let k = 0; k < 3; k++) {
          const v = indices ? indices.get(t + k, 0) : t + k;
          if (v >= position.count) throw new GlbError('INVALID');
          triangles.push(base + v);
        }
        colours.push(toByte(factor[0]!), toByte(factor[1]!), toByte(factor[2]!));
        if (triangles.length / 3 > GLB_MAX_TRIANGLES) throw new GlbError('TOO_LARGE');
      }
    }
    for (const child of (Array.isArray(node.children) ? node.children : []) as number[]) visit(child, world, depth + 1);
  };
  const scenes = Array.isArray(json.scenes) ? (json.scenes as Json[]) : [];
  const scene = scenes[typeof json.scene === 'number' ? json.scene : 0];
  const roots = scene && Array.isArray(scene.nodes) ? (scene.nodes as number[]) : nodes.map((_, i) => i);
  for (const root of roots) visit(root, IDENTITY, 0);
  if (triangles.length === 0) throw new GlbError('EMPTY');
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]!); maxX = Math.max(maxX, positions[i]!);
    minY = Math.min(minY, positions[i + 1]!); maxY = Math.max(maxY, positions[i + 1]!);
    minZ = Math.min(minZ, positions[i + 2]!); maxZ = Math.max(maxZ, positions[i + 2]!);
  }
  if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite)) throw new GlbError('INVALID');
  return { positions: new Float32Array(positions), triangles: new Uint32Array(triangles), colours: new Uint8Array(colours), size: { width: maxX - minX, height: maxY - minY, depth: maxZ - minZ } };
}

export interface PreviewPolygon { points: string; fill: string }

/**
 * The mesh turned by `yaw` (about y) and `pitch` (about x), drawn orthographically into a `side × side` square with a
 * margin, far triangles first, back faces dropped, each flat-shaded by a light from the viewer's upper left.
 */
export function projectMesh(mesh: GlbMesh, yaw: number, pitch: number, side: number): PreviewPolygon[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const n = mesh.positions.length / 3;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) { mx += mesh.positions[3 * i]!; my += mesh.positions[3 * i + 1]!; mz += mesh.positions[3 * i + 2]!; }
  mx /= n; my /= n; mz /= n;
  const turned = new Float32Array(mesh.positions.length);
  let extent = 1e-6;
  for (let i = 0; i < n; i++) {
    const x = mesh.positions[3 * i]! - mx, y = mesh.positions[3 * i + 1]! - my, z = mesh.positions[3 * i + 2]! - mz;
    const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;
    const y2 = cp * y - sp * z1, z2 = sp * y + cp * z1;
    turned[3 * i] = x1; turned[3 * i + 1] = y2; turned[3 * i + 2] = z2;
    extent = Math.max(extent, Math.abs(x1), Math.abs(y2));
  }
  const scale = (side * 0.45) / extent;
  const light = [-0.4, 0.6, 0.7];
  const out: { depth: number; polygon: PreviewPolygon }[] = [];
  for (let t = 0; t < mesh.triangles.length / 3; t++) {
    const [a, b, c] = [mesh.triangles[3 * t]!, mesh.triangles[3 * t + 1]!, mesh.triangles[3 * t + 2]!];
    const ax = turned[3 * a]!, ay = turned[3 * a + 1]!, az = turned[3 * a + 2]!;
    const ux = turned[3 * b]! - ax, uy = turned[3 * b + 1]! - ay, uz = turned[3 * b + 2]! - az;
    const vx = turned[3 * c]! - ax, vy = turned[3 * c + 1]! - ay, vz = turned[3 * c + 2]! - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length === 0 || nz <= 0) continue; // degenerate or facing away (the viewer looks along −z)
    const shade = 0.35 + 0.65 * Math.max(0, (nx * light[0]! + ny * light[1]! + nz * light[2]!) / length);
    const rgb = [0, 1, 2].map((k) => Math.round(mesh.colours[3 * t + k]! * shade));
    const point = (v: number) => `${(side / 2 + turned[3 * v]! * scale).toFixed(1)},${(side / 2 - turned[3 * v + 1]! * scale).toFixed(1)}`;
    out.push({ depth: (az + turned[3 * b + 2]! + turned[3 * c + 2]!) / 3, polygon: { points: `${point(a)} ${point(b)} ${point(c)}`, fill: `rgb(${rgb.join(',')})` } });
  }
  return out.sort((p, q) => p.depth - q.depth).map((entry) => entry.polygon);
}
