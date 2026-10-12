/**
 * Format conversion to GLB (FR-AST-02): OBJ via obj2gltf in-process, FBX via Blender
 * headless (Docker image in production, local binary on a dev machine, or disabled).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const execFileAsync = promisify(execFile);

export class ConversionError extends Error {
  constructor(
    message: string,
    /** What went wrong, for the screens: OBJ_CONVERSION, FBX_CONVERSION, FBX_UNAVAILABLE, GLTF_UNREADABLE, GLB_INVALID. */
    readonly code = 'CONVERSION_FAILED',
    readonly userFacing = true,
  ) {
    super(message);
    this.name = 'ConversionError';
  }
}

export async function objToGlb(obj: Buffer): Promise<Buffer> {
  // obj2gltf is CommonJS with a function default export.
  const mod = (await import('obj2gltf')) as unknown as { default?: (p: string, o?: object) => Promise<Buffer> } & ((p: string, o?: object) => Promise<Buffer>);
  const obj2gltf = mod.default ?? mod;
  const dir = await mkdtemp(join(tmpdir(), 'keyif-obj-'));
  try {
    const path = join(dir, 'model.obj');
    await writeFile(path, obj);
    // Materials/textures referenced by the OBJ are not part of a single-file upload; obj2gltf falls back to defaults.
    const glb = await obj2gltf(path, { binary: true, checkTransparency: false, unlit: false, secure: true });
    return Buffer.from(glb);
  } catch (err) {
    throw new ConversionError(`OBJ could not be converted: ${(err as Error).message}`, 'OBJ_CONVERSION');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const BLENDER_SCRIPT = `
import bpy, sys
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True)
`;

export async function fbxToGlb(fbx: Buffer): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError(
      'FBX conversion is not available in this environment. Export your scan as GLB or OBJ, or contact support.',
      'FBX_UNAVAILABLE',
    );
  }
  const dir = await mkdtemp(join(resolve(config.WORKER_TMP_DIR), 'fbx-'));
  try {
    const src = join(dir, 'model.fbx');
    const dst = join(dir, 'model.glb');
    const script = join(dir, 'convert.py');
    await writeFile(src, fbx);
    await writeFile(script, BLENDER_SCRIPT);
    const args = ['--background', '--python', script, '--', src, dst];
    if (config.BLENDER_MODE === 'local') {
      await execFileAsync('blender', args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    } else {
      await execFileAsync(
        'docker',
        ['run', '--rm', '--network', 'none', '-v', `${dir}:/work`, config.BLENDER_DOCKER_IMAGE, 'blender', '--background', '--python', '/work/convert.py', '--', '/work/model.fbx', '/work/model.glb'],
        { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
      );
    }
    return await readFile(dst);
  } catch (err) {
    if (err instanceof ConversionError) throw err;
    throw new ConversionError(`FBX could not be converted: ${(err as Error).message.split('\n')[0]}`, 'FBX_CONVERSION');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** glTF (JSON) with external buffers cannot be resolved from a single upload; embedded/base64 files work. */
export async function gltfJsonToGlb(gltf: Buffer): Promise<Buffer> {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  try {
    const json = JSON.parse(gltf.toString('utf8'));
    const doc = await io.readJSON({ json, resources: {} });
    return Buffer.from(await io.writeBinary(doc));
  } catch (err) {
    throw new ConversionError(
      `glTF could not be read (${(err as Error).message}). Upload a .glb, or a .gltf with embedded buffers and textures.`,
      'GLTF_UNREADABLE',
    );
  }
}
