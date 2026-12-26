/** The two conversions to GLB that need no Blender, and the error of every conversion. Reads no configuration, so that the model process can use it. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GlbRefusedError } from './glb-limits.js';
import { readGltf, writeGlb } from './glb.js';

export class ConversionError extends Error {
  constructor(
    message: string,
    /** What went wrong, for the screens: OBJ_CONVERSION, FBX_CONVERSION, FBX_UNAVAILABLE, GLTF_UNREADABLE, GLB_INVALID. */
    readonly code = 'CONVERSION_FAILED',
    readonly userFacing = true,
    /** The cause as the converter gave it (commands, paths): for the worker's log only, never on the asset. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ConversionError';
  }

  /**
   * Set when a Blender run failed for a reason that is not the file's: it ran out of time, could not be started, was
   * stopped, or the disk failed. `code` and the message stay what they were, so `process-asset` and the screens are
   * unchanged; the scan measurement (OC-10a part 3a) reads this to try again instead of calling the scan unreadable.
   */
  plumbing?: 'TIMEOUT' | 'SPAWN' | 'ABORTED' | 'IO';
}

export async function objToGlb(obj: Buffer): Promise<Buffer> {
  // obj2gltf is CommonJS with a function default export.
  const mod = (await import('obj2gltf')) as unknown as { default?: (p: string, o?: object) => Promise<Buffer> } & ((p: string, o?: object) => Promise<Buffer>);
  const obj2gltf = mod.default ?? mod;
  const dir = await mkdtemp(join(tmpdir(), 'keyif-obj-'));
  try {
    const path = join(dir, 'model.obj');
    await writeFile(path, obj); // a full disk is not the file's fault: an ordinary error
    try {
      // Materials/textures referenced by the OBJ are not part of a single-file upload; obj2gltf falls back to defaults.
      const glb = await obj2gltf(path, { binary: true, checkTransparency: false, unlit: false, secure: true });
      return Buffer.from(glb);
    } catch (err) {
      throw new ConversionError('The OBJ file could not be converted.', 'OBJ_CONVERSION', true, String((err as Error).message));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** glTF (JSON) with external buffers cannot be resolved from a single upload; embedded/base64 files work. */
export async function gltfJsonToGlb(gltf: Buffer): Promise<Buffer> {
  try {
    return await writeGlb(await readGltf({ json: JSON.parse(gltf.toString('utf8')), resources: {} }));
  } catch (err) {
    if (err instanceof GlbRefusedError) throw err;
    throw new ConversionError(
      'The glTF file could not be read. Upload a .glb, or a .gltf with embedded buffers and textures.',
      'GLTF_UNREADABLE', true, (err as Error).message,
    );
  }
}
