import { DEFAULT_LIMITS } from '@keyif/catalog-manifest';
import { parseJson } from './errors.js';
const MAX_DECODED_BYTES = 64 * 1024 * 1024;
export const ALLOWED_EXTENSIONS = new Set([
  'EXT_meshopt_compression',
  'EXT_texture_webp',
  'KHR_mesh_quantization',
  'KHR_texture_transform',
  'KHR_materials_unlit',
  'KHR_materials_ior',
  'KHR_materials_specular',
  'KHR_materials_clearcoat',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_emissive_strength',
  'KHR_materials_sheen',
  'KHR_materials_anisotropy',
  'KHR_materials_pbrSpecularGlossiness',
]);
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('invalid_glb');
  return v as Obj;
};
const integer = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('invalid_glb');
  return v;
};
const array = (v: unknown): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error('invalid_glb');
  return v;
};
/** Allocation checks run before NodeIO/meshopt see attacker-controlled counts. */
export function requireEmbeddedGlb(buffer: Buffer): void {
  if (
    buffer.length < 20 ||
    buffer.toString('ascii', 0, 4) !== 'glTF' ||
    buffer.readUInt32LE(4) !== 2 ||
    buffer.readUInt32LE(8) !== buffer.length ||
    buffer.readUInt32LE(16) !== 0x4e4f534a
  )
    throw new Error('invalid_glb');
  const end = 20 + buffer.readUInt32LE(12);
  if (end > buffer.length) throw new Error('invalid_glb');
  const data = object(parseJson(buffer.toString('utf8', 20, end).trim()));
  const stack: { value: unknown; depth: number }[] = [{ value: data, depth: 0 }];
  let nodes = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (++nodes > 100000 || depth > 64) throw new Error('json_depth_budget');
    if (value && typeof value === 'object')
      for (const [key, child] of Object.entries(value)) {
        if (key === 'uri') throw new Error('external_resource');
        if (key === 'extensions' && child && typeof child === 'object')
          for (const name of Object.keys(child))
            if (!ALLOWED_EXTENSIONS.has(name)) throw new Error('extension_unsupported');
        stack.push({ value: child, depth: depth + 1 });
      }
  }
  for (const ext of [...array(data.extensionsUsed), ...array(data.extensionsRequired)])
    if (typeof ext !== 'string' || !ALLOWED_EXTENSIONS.has(ext))
      throw new Error('extension_unsupported');
  const buffers = array(data.buffers).map(object);
  const views = array(data.bufferViews).map(object);
  const accessors = array(data.accessors).map(object);
  let decoded = 0;
  let viewBytes = 0;
  let accessorBytes = 0;
  for (const b of buffers)
    if (integer(b.byteLength) > MAX_DECODED_BYTES) throw new Error('buffer_budget');
  for (const v of views) {
    const length = integer(v.byteLength);
    const offset = integer(v.byteOffset ?? 0);
    const b = buffers[integer(v.buffer)];
    if (!b || offset + length > integer(b.byteLength) || (viewBytes += length) > MAX_DECODED_BYTES)
      throw new Error('buffer_view_budget');
    const ext = v.extensions ? object(v.extensions).EXT_meshopt_compression : undefined;
    if (ext !== undefined) {
      if (!array(data.extensionsUsed).includes('EXT_meshopt_compression'))
        throw new Error('extension_unsupported');
      const m = object(ext);
      const size = integer(m.count) * integer(m.byteStride);
      if (
        !integer(m.byteStride) ||
        !Number.isSafeInteger(size) ||
        (decoded += size) > MAX_DECODED_BYTES ||
        size !== length
      )
        throw new Error('meshopt_budget');
      const source = buffers[integer(m.buffer)];
      if (
        !source ||
        integer(m.byteOffset ?? 0) + integer(m.byteLength) > integer(source.byteLength)
      )
        throw new Error('meshopt_budget');
    }
  }
  const components: Record<string, number> = {
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT2: 4,
    MAT3: 9,
    MAT4: 16,
  };
  const sizes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  for (const a of accessors) {
    if (a.sparse !== undefined) throw new Error('sparse_unsupported');
    const count = integer(a.count);
    const elem = components[String(a.type)];
    const comp = sizes[integer(a.componentType)];
    const view = views[integer(a.bufferView)];
    if (!view || !elem || !comp) throw new Error('accessor_budget');
    const bytes = count * elem * comp;
    const offset = integer(a.byteOffset ?? 0);
    const stride = integer(view.byteStride ?? elem * comp);
    if (
      stride < elem * comp ||
      !Number.isSafeInteger(bytes) ||
      bytes > integer(view.byteLength) ||
      offset + (count ? (count - 1) * stride + elem * comp : 0) > integer(view.byteLength) ||
      (accessorBytes += bytes) > MAX_DECODED_BYTES
    )
      throw new Error('accessor_budget');
  }
  const positions = new Set<number>();
  let vertices = 0;
  for (const mesh of array(data.meshes).map(object))
    for (const primitive of array(mesh.primitives).map(object)) {
      const index = integer(object(primitive.attributes).POSITION);
      const position = accessors[index];
      if (!position || position.type !== 'VEC3') throw new Error('invalid_position');
      if (!positions.has(index)) {
        vertices += integer(position.count);
        positions.add(index);
      }
      if (vertices > 3 * DEFAULT_LIMITS.maxTriangles) throw new Error('vertex_budget');
    }
}
