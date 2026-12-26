/**
 * What a glTF file may declare (GENEL-27). The library allocates what the JSON announces before it looks at the data, so
 * these checks run on the JSON first: every declared count must fit the data that is there, and everything the file makes
 * the worker hold, copy or walk has an upper bound. The bounds are far above what a model may have in the end
 * (`validateGlb`), so a file that is only too detailed still gets that check's message with its numbers.
 */
import type { Document, GLTF, JSONDocument } from '@gltf-transform/core';
import sharp from 'sharp';

export class GlbRefusedError extends Error {
  constructor(
    /** For the screens (`assetIssues`): more declared than there is, more than the worker takes, or too many pixels. */
    readonly code: 'GLB_DATA_MISMATCH' | 'GLB_TOO_COMPLEX' | 'TEXTURE_OVER_BUDGET',
    message: string,
  ) {
    super(message);
    this.name = 'GlbRefusedError';
  }
}

export const GLB_LIMITS = {
  /** Brackets and commas of the JSON: its objects, lists and values. */
  jsonTokens: 1_000_000,
  jsonDepth: 1_000,
  nodeDepth: 500,
  /** Bytes of all data once read: accessors, decompressed views, images and the copies made per primitive. A plain 60 MB upload fits. */
  dataBytes: 128 * 1024 * 1024,
  /** Vertices plus indices of every mesh, once for each node that uses it. */
  drawnElements: 10_000_000,
  /** All textures together, decoded: eight of 4096 x 4096. */
  texturePixels: 8 * 4096 * 4096,
  accessors: 20_000, bufferViews: 20_000, images: 1_000, materials: 2_000, meshes: 10_000, nodes: 20_000,
  /** Primitives and morph targets of all meshes. */
  primitives: 10_000,
} as const;

const tooComplex = (what: string) => new GlbRefusedError('GLB_TOO_COMPLEX', `The model is too large to process: ${what}.`);
const mismatch = (what: string) => new GlbRefusedError('GLB_DATA_MISMATCH', `The file declares data that it does not contain: ${what}.`);

/** The JSON chunk of a GLB, where the library reads it; empty when there is none (the library then says what is wrong). */
export function glbJsonChunk(glb: Uint8Array): Uint8Array {
  if (glb.byteLength < 20) return glb.subarray(0, 0);
  return glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true));
}

/** Before JSON.parse: how many values the text holds and how deep they are nested. Text inside strings does not count. */
export function requireParsableJson(text: Uint8Array): void {
  let tokens = 0, depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === 0x5c) i++; // a backslash and what it escapes
      else if (c === 0x22) quoted = false;
    } else if (c === 0x22) quoted = true;
    else if (c === 0x2c) tokens++;
    else if (c === 0x7b || c === 0x5b) {
      tokens++;
      if (++depth > GLB_LIMITS.jsonDepth) throw tooComplex('its description is nested too deeply');
    } else if (c === 0x7d || c === 0x5d) depth--;
  }
  if (tokens > GLB_LIMITS.jsonTokens) throw tooComplex('its description has too many values');
}

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4, 5130: 8, 5131: 2 };
const ELEMENT_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const MESHOPT = 'EXT_meshopt_compression';

/** The bytes a buffer really has: the binary chunk, or its data URI (at most). A buffer kept elsewhere is refused by the library. */
function bufferBytes(buffer: GLTF.IBuffer | undefined, resources: JSONDocument['resources']): number {
  if (!buffer) return -1;
  if (buffer.uri === undefined) return resources['@glb.bin']?.byteLength ?? 0;
  const read = resources[buffer.uri];
  if (read) return read.byteLength;
  if (!buffer.uri.startsWith('data:')) return Infinity;
  const text = buffer.uri.length - buffer.uri.indexOf(',') - 1;
  return buffer.uri.slice(0, 200).includes(';base64,') ? Math.ceil((text * 3) / 4) : text;
}

/** Before the library builds the document: declared counts against the data, and the bounds of `GLB_LIMITS`. */
export function requireDeclaredDataFits({ json, resources }: JSONDocument): void {
  const list = <T>(value: T[] | undefined, name: string, limit = Infinity): T[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry !== 'object')) throw mismatch(`${name} is not a list`);
    if (value.length > limit) throw tooComplex(`${value.length} ${name}, the limit is ${limit}`);
    return value;
  };
  const count = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw mismatch(`${name} is not a count`);
    return value;
  };
  let bytes = 0;
  const hold = (more: number) => {
    bytes += more;
    if (bytes > GLB_LIMITS.dataBytes) throw tooComplex(`more than ${GLB_LIMITS.dataBytes / 1024 / 1024} MB of data`);
  };

  const buffers = list(json.buffers, 'buffers').map((buffer) => bufferBytes(buffer, resources));
  const compressed = json.extensionsUsed?.includes(MESHOPT) ?? false;
  const views = list(json.bufferViews, 'bufferViews', GLB_LIMITS.bufferViews).map((view, i) => {
    const name = `buffer view ${i}`;
    const inside = (part: { buffer?: number; byteOffset?: number; byteLength?: number }) => {
      const length = count(part.byteLength, name);
      if (count(part.byteOffset ?? 0, name) + length > (buffers[part.buffer!] ?? -1)) throw mismatch(`${name} ends after its buffer`);
      return length;
    };
    const packed = compressed ? (view.extensions?.[MESHOPT] as { buffer: number; count: number; byteStride: number } | undefined) : undefined;
    // The uncompressed copy a compressed view stands for may be missing (its buffer is only a placeholder).
    if (!packed) return { bytes: inside(view), stride: view.byteStride };
    inside(packed);
    const unpacked = count(packed.count, name) * count(packed.byteStride, name);
    hold(unpacked);
    return { bytes: unpacked, stride: view.byteStride };
  });

  const accessors = list(json.accessors, 'accessors', GLB_LIMITS.accessors).map((accessor, i) => {
    const name = `accessor ${i}`;
    const width = ELEMENT_SIZE[accessor.type];
    const inView = (part: { bufferView?: number; byteOffset?: number }, elements: number, elementBytes: number | undefined) => {
      const view = views[part.bufferView!];
      if (!view || !elementBytes) throw mismatch(`${name} has no readable data`);
      const end = elements ? count(part.byteOffset ?? 0, name) + (elements - 1) * (view.stride ?? elementBytes) + elementBytes : 0;
      if (end > view.bytes) throw mismatch(`${name} has more elements than its buffer view`);
      hold(elements * elementBytes);
    };
    const component = COMPONENT_BYTES[accessor.componentType];
    if (!width || !component) throw mismatch(`${name} has an unknown type`);
    const elements = count(accessor.count, name), size = elements * width * component;
    // Without a buffer view the format says "all zeros": legal, and only the bound applies.
    if (accessor.bufferView === undefined) hold(size);
    else inView(accessor, elements, width * component);
    if (accessor.sparse) {
      const changed = count(accessor.sparse.count, name);
      if (changed > elements) throw mismatch(`${name} replaces more elements than it has`);
      inView(accessor.sparse.indices, changed, COMPONENT_BYTES[accessor.sparse.indices?.componentType]);
      inView(accessor.sparse.values, changed, width * component);
    }
    return { count: elements, bytes: size, stored: accessor.bufferView !== undefined || !!accessor.sparse };
  });

  // The library copies the bytes of every image and of every metadata column, also when they share a buffer view.
  const metadata = json.extensions?.EXT_structural_metadata as { propertyTables?: { properties?: Record<string, Record<string, unknown>> }[] } | undefined;
  for (const table of list(metadata?.propertyTables, 'property tables')) for (const column of Object.values(table.properties ?? {})) {
    for (const key of ['values', 'arrayOffsets', 'stringOffsets']) hold(views[column[key] as number]?.bytes ?? 0);
  }
  for (const image of list(json.images, 'images', GLB_LIMITS.images)) hold(views[image.bufferView!]?.bytes ?? 0);
  list(json.materials, 'materials', GLB_LIMITS.materials);

  const nodes = list(json.nodes, 'nodes', GLB_LIMITS.nodes);
  const uses = new Map<number, number>();
  for (const { mesh } of nodes) if (mesh !== undefined) uses.set(mesh, (uses.get(mesh) ?? 0) + 1);
  let primitives = 0, drawn = 0;
  list(json.meshes, 'meshes', GLB_LIMITS.meshes).forEach((mesh, i) => {
    let elements = 0;
    for (const primitive of list(mesh.primitives, 'primitives')) {
      primitives += 1 + list(primitive.targets, 'targets').length;
      const indices = accessors[primitive.indices!];
      const position = accessors[primitive.attributes?.POSITION as number];
      // Draco keeps the positions in the extension.
      if (position && !position.stored && !primitive.extensions?.KHR_draco_mesh_compression) throw mismatch(`mesh ${i} has no positions`);
      elements += (indices?.count ?? 0) + (position?.count ?? 0);
      // A triangle list without indices gets vertices of its own (`indexTriangles`), also when it shares its accessors.
      if (!indices && (primitive.mode ?? 4) === 4) {
        for (const part of [primitive.attributes ?? {}, ...(primitive.targets ?? [])]) for (const index of Object.values(part)) hold(accessors[index as number]?.bytes ?? 0);
      }
    }
    drawn += elements * Math.max(1, uses.get(i) ?? 0);
  });
  if (primitives > GLB_LIMITS.primitives) throw tooComplex(`${primitives} primitives and morph targets, the limit is ${GLB_LIMITS.primitives}`);
  if (drawn > GLB_LIMITS.drawnElements) throw tooComplex(`its meshes are drawn with more than ${GLB_LIMITS.drawnElements} vertices and indices`);
  // Resampling an animation copies the keyframes of every sampler.
  for (const animation of list(json.animations, 'animations')) for (const sampler of list(animation.samplers, 'samplers')) {
    hold((accessors[sampler.input]?.bytes ?? 0) + (accessors[sampler.output]?.bytes ?? 0));
  }

  // The library gives a node one parent (the last that names it), so the tree cannot grow; its depth and loops can.
  const parents = new Map<number, number>();
  nodes.forEach((node, i) => { for (const child of node.children ?? []) if (nodes[child]) parents.set(child, i); });
  for (const start of parents.keys()) {
    let depth = 0;
    for (let node: number | undefined = start; node !== undefined; node = parents.get(node)) {
      if (++depth > GLB_LIMITS.nodeDepth) throw tooComplex(`its nodes are nested more than ${GLB_LIMITS.nodeDepth} deep or in a circle`);
    }
  }
}

/** Before anything decodes an image (`prune` decodes them all at once): the sizes their headers state. */
export async function requireTexturePixels(doc: Document): Promise<void> {
  let pixels = 0;
  for (const texture of doc.getRoot().listTextures()) {
    const image = texture.getImage();
    if (!image) continue;
    // An image that cannot be read is not decoded either; `inspectGlb` reports it.
    const meta = await sharp(image).metadata().catch(() => null);
    pixels += (meta?.width ?? 0) * (meta?.height ?? 0);
    if (pixels > GLB_LIMITS.texturePixels) throw new GlbRefusedError('TEXTURE_OVER_BUDGET', 'The textures of the model are too large. Export them smaller.');
  }
}
