/**
 * What a glTF file declares, checked before the library builds a document from it (GENEL-27): types, counts and references
 * are what the format says, every declared element is in the file, and all of it together has one upper bound. How long a
 * model may take and how much memory it may use is not decided here but by the process it runs in (model-child.ts).
 */
import type { GLTF, JSONDocument } from '@gltf-transform/core';

/** A model the worker does not take. `code` is for the screens (`assetIssues`), `detail` for the worker's log only. */
export class GlbRefusedError extends Error {
  constructor(
    readonly code: 'GLB_DATA_MISMATCH' | 'GLB_TOO_COMPLEX' | 'TEXTURE_FORMAT',
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'GlbRefusedError';
  }
}
export const tooComplex = (detail: string) => new GlbRefusedError('GLB_TOO_COMPLEX', 'The model is too large to process.', detail);
const mismatch = (detail: string) => new GlbRefusedError('GLB_DATA_MISMATCH', 'The file declares data that it does not contain.', detail);

/** Bytes of all accessors, decompressed views and images together. A plain 60 MB upload fits. */
const MAX_DATA_BYTES = 128 * 1024 * 1024;
// Maps, so that only these keys, of these types, have a value.
const COMPONENT_BYTES = new Map<unknown, number>([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4], [5130, 8], [5131, 2]]);
const SPARSE_INDEX_BYTES = new Map<unknown, number>([[5121, 1], [5123, 2], [5125, 4]]);
const ELEMENT_SIZE = new Map<unknown, number>([['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4], ['MAT2', 4], ['MAT3', 9], ['MAT4', 16]]);
const MESHOPT = 'EXT_meshopt_compression';

function count(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw mismatch(`${name} is not a count`);
  return value;
}
function list<T>(value: T[] | null | undefined, name: string): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry !== 'object')) throw mismatch(`${name} is not a list`);
  return value;
}
/** The entry a reference names. */
function at<T>(entries: T[], index: unknown, name: string): T {
  if (count(index, name) >= entries.length) throw mismatch(`${name} names an entry that is not there`);
  return entries[index as number]!;
}

/** The bytes a buffer really has: the binary chunk, or its data URI (at most). The library refuses a buffer kept elsewhere. */
function bufferBytes({ uri }: GLTF.IBuffer, resources: JSONDocument['resources']): number {
  if (uri === undefined) return resources['@glb.bin']?.byteLength ?? 0;
  if (typeof uri !== 'string') throw mismatch('a buffer address is not text');
  if (!uri.startsWith('data:')) return Infinity;
  const length = uri.length - uri.indexOf(',') - 1;
  return uri.slice(0, 200).includes(';base64,') ? Math.ceil((length * 3) / 4) : length;
}

export function requireDeclaredDataFits({ json, resources }: JSONDocument): void {
  let bytes = 0;
  const hold = (more: number) => {
    bytes += more;
    if (bytes > MAX_DATA_BYTES) throw tooComplex(`more than ${MAX_DATA_BYTES} bytes of data`);
  };

  const buffers = list(json.buffers, 'buffers').map((buffer) => bufferBytes(buffer, resources));
  const compressed = Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes(MESHOPT);
  const views = list(json.bufferViews, 'bufferViews').map((view, i) => {
    const name = `buffer view ${i}`;
    const stride = view.byteStride === undefined ? undefined : count(view.byteStride, name);
    const inside = (part: { buffer: number; byteOffset?: number; byteLength: number }) => {
      const length = count(part.byteLength, name);
      if (count(part.byteOffset ?? 0, name) + length > at(buffers, part.buffer, name)) throw mismatch(`${name} ends after its buffer`);
      return length;
    };
    const packed = compressed ? (view.extensions?.[MESHOPT] as { buffer: number; byteLength: number; count: number; byteStride: number } | undefined) : undefined;
    // The uncompressed copy a compressed view stands for may be missing: its buffer is only a placeholder.
    if (!packed) return { bytes: inside(view), stride };
    inside(packed);
    const unpacked = count(packed.count, name) * count(packed.byteStride, name);
    hold(unpacked);
    return { bytes: unpacked, stride };
  });

  const accessors = list(json.accessors, 'accessors');
  accessors.forEach((accessor, i) => {
    const name = `accessor ${i}`;
    const inView = (part: { bufferView?: number; byteOffset?: number }, elements: number, elementBytes: number) => {
      const view = at(views, part.bufferView, name);
      const end = count(part.byteOffset ?? 0, name) + (elements - 1) * (view.stride ?? elementBytes) + elementBytes;
      if (elements && end > view.bytes) throw mismatch(`${name} has more elements than its buffer view`);
      hold(elements * elementBytes);
    };
    const elementBytes = (ELEMENT_SIZE.get(accessor.type) ?? 0) * (COMPONENT_BYTES.get(accessor.componentType) ?? 0);
    if (!elementBytes) throw mismatch(`${name} has an unknown type`);
    const elements = count(accessor.count, name);
    // Without a buffer view the elements are zeros, which the format allows.
    if (accessor.bufferView === undefined) hold(elements * elementBytes);
    else inView(accessor, elements, elementBytes);
    if (accessor.sparse) {
      const { sparse } = accessor, changed = count(sparse.count, name);
      if (changed > elements) throw mismatch(`${name} replaces more elements than it has`);
      // Type and count of the replaced elements are the accessor's; the parts have none of their own.
      const { indices, values } = sparse as unknown as Record<'indices' | 'values', Record<string, never>>;
      const indexBytes = SPARSE_INDEX_BYTES.get(indices?.componentType);
      if (!indexBytes || !values || ['type', 'count'].some((key) => key in indices || key in values) || 'componentType' in values) throw mismatch(`${name} has sparse parts of another type`);
      inView(indices, changed, indexBytes);
      inView(values, changed, elementBytes);
    }
  });
  for (const image of list(json.images, 'images')) if (image.bufferView !== undefined) hold(at(views, image.bufferView, 'an image').bytes);

  const nodes = list(json.nodes, 'nodes'), meshes = list(json.meshes, 'meshes');
  for (const scene of list(json.scenes, 'scenes')) for (const node of scene.nodes ?? []) at(nodes, node, 'a scene');
  for (const node of nodes) {
    if (node.mesh !== undefined) at(meshes, node.mesh, 'a node');
    for (const child of node.children ?? []) at(nodes, child, 'a node');
  }
  for (const mesh of meshes) for (const primitive of list(mesh.primitives, 'primitives')) {
    if (primitive.indices !== undefined) at(accessors, primitive.indices, 'a primitive');
    for (const attributes of [primitive.attributes ?? {}, ...list(primitive.targets, 'targets')]) for (const index of Object.values(attributes)) at(accessors, index, 'an attribute');
  }
}

/** JPEG, PNG or WebP by the first bytes, whatever type the file names: the images a model may have. */
export function isRasterImage(bytes: Uint8Array): boolean {
  const starts = (signature: number[], from = 0) => signature.every((byte, i) => bytes[from + i] === byte);
  return starts([0xff, 0xd8, 0xff]) || starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8));
}
