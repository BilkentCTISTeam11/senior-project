/**
 * A23: a light reading of a binary glTF for the proxy-mesh library — only the JSON chunk is parsed (accessor
 * counts and the POSITION min/max the glTF spec requires), so no mesh data is decoded in the API. Node transforms
 * are not applied: templates are expected to be exported with their geometry at the origin.
 */
export class GlbError extends Error {
  constructor(readonly code: 'GLB_FORMAT' | 'GLB_VERSION' | 'GLB_JSON' | 'GLB_EMPTY', message: string) {
    super(message);
  }
}

export interface GlbSummary {
  triangles: number;
  min: [number, number, number];
  max: [number, number, number];
  /** Metres: x span, z span, y span (glTF is Y-up). */
  size: { width: number; depth: number; height: number };
  normals: boolean;
}

interface GltfJson {
  meshes?: { primitives?: { mode?: number; indices?: number; attributes?: Record<string, number> }[] }[];
  accessors?: { count?: number; min?: number[]; max?: number[] }[];
}

const JSON_CHUNK = 0x4e4f534a; // "JSON"

export function inspectGlb(buffer: Buffer): GlbSummary {
  if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'glTF') throw new GlbError('GLB_FORMAT', 'Not a binary glTF (.glb) file.');
  if (buffer.readUInt32LE(4) !== 2) throw new GlbError('GLB_VERSION', 'Only glTF 2.0 is supported.');
  const chunkLength = buffer.readUInt32LE(12);
  if (buffer.readUInt32LE(16) !== JSON_CHUNK || 20 + chunkLength > buffer.length) {
    throw new GlbError('GLB_JSON', 'The glTF JSON chunk is missing or truncated.');
  }
  let json: GltfJson;
  try {
    json = JSON.parse(buffer.toString('utf8', 20, 20 + chunkLength)) as GltfJson;
  } catch {
    throw new GlbError('GLB_JSON', 'The glTF JSON chunk is not valid JSON.');
  }

  const accessors = json.accessors ?? [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  let primitives = 0;
  let normals = true;
  for (const mesh of json.meshes ?? []) {
    for (const p of mesh.primitives ?? []) {
      const position = p.attributes?.POSITION;
      if (position === undefined || !accessors[position]) continue;
      primitives += 1;
      if (p.attributes?.NORMAL === undefined) normals = false;
      const acc = accessors[position]!;
      if (acc.min?.length === 3 && acc.max?.length === 3) {
        for (let i = 0; i < 3; i += 1) {
          min[i] = Math.min(min[i]!, acc.min[i]!);
          max[i] = Math.max(max[i]!, acc.max[i]!);
        }
      }
      // Mode 4 (TRIANGLES) is the default; strips and fans are rare in exported assets and not counted.
      if ((p.mode ?? 4) === 4) {
        const count = p.indices !== undefined ? accessors[p.indices]?.count : acc.count;
        triangles += Math.floor((count ?? 0) / 3);
      }
    }
  }
  if (primitives === 0 || !Number.isFinite(min[0])) throw new GlbError('GLB_EMPTY', 'The file has no measurable mesh.');
  return {
    triangles,
    min,
    max,
    size: { width: max[0] - min[0], depth: max[2] - min[2], height: max[1] - min[1] },
    normals,
  };
}

/** A23 "Kalite testleri". */
export interface ProxyChecks {
  normals: boolean;
  pivot: boolean;
  bounds: boolean;
  mobile: boolean;
}

export interface SizeRangesCm {
  widthMinCm: number;
  widthMaxCm: number;
  depthMinCm: number;
  depthMaxCm: number;
  heightMinCm: number;
  heightMaxCm: number;
}

export const PROXY_MOBILE_TRIANGLES = 20_000;
export const PROXY_MOBILE_BYTES = 2 * 1024 * 1024;

/**
 * - normals: every primitive carries normals (the editor lights proxies);
 * - pivot: the base rests on y = 0 and the mesh is centred on x (and on z unless it hangs on a wall);
 * - bounds: the mesh's own size lies inside the size range the template is meant for;
 * - mobile: small enough for the mobile editor.
 */
export function proxyChecks(
  glb: Pick<GlbSummary, 'min' | 'max' | 'size' | 'normals' | 'triangles'>,
  fileSize: number,
  ranges: SizeRangesCm,
  anchor: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE',
): ProxyChecks {
  const near = (value: number, span: number) => Math.abs(value) <= Math.max(0.005, span * 0.02);
  const centreX = (glb.min[0] + glb.max[0]) / 2;
  const centreZ = (glb.min[2] + glb.max[2]) / 2;
  return {
    normals: glb.normals,
    pivot:
      near(glb.min[1], glb.size.height) &&
      near(centreX, glb.size.width) &&
      (anchor === 'WALL' || near(centreZ, glb.size.depth)),
    bounds: sizeWithin(glb.size, ranges),
    mobile: glb.triangles <= PROXY_MOBILE_TRIANGLES && fileSize <= PROXY_MOBILE_BYTES,
  };
}

/** The mesh's own size (metres) lies inside the template's ranges (centimetres, half a centimetre of slack). */
export function sizeWithin(size: GlbSummary['size'], ranges: SizeRangesCm): boolean {
  const within = (m: number, lo: number, hi: number) => m * 100 >= lo - 0.5 && m * 100 <= hi + 0.5;
  return (
    within(size.width, ranges.widthMinCm, ranges.widthMaxCm) &&
    within(size.depth, ranges.depthMinCm, ranges.depthMaxCm) &&
    within(size.height, ranges.heightMinCm, ranges.heightMaxCm)
  );
}

export const allPassed = (checks: ProxyChecks) => Object.values(checks).every(Boolean);
