/**
 * Format conversion to GLB (FR-AST-02): OBJ via obj2gltf in-process, FBX via Blender
 * headless (Docker image in production, local binary on a dev machine, or disabled).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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
  return blenderConvert(fbx, 'fbx', 'glb', BLENDER_SCRIPT, 'FBX_CONVERSION');
}

const USDZ_IMPORT_SCRIPT = `
import bpy, sys, json
from pxr import Usd, UsdGeom
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
max_triangles, max_texture_px = int(argv[2]), int(argv[3])
bpy.ops.wm.read_factory_settings(use_empty=True)
stage = Usd.Stage.Open(src)
if not stage:
    raise RuntimeError('USD stage could not be opened')
mpu = float(UsdGeom.GetStageMetersPerUnit(stage))
up_axis = str(UsdGeom.GetStageUpAxis(stage))
print('KEYIF_USDZ_SOURCE ' + json.dumps(dict(metersPerUnit=mpu, upAxis=up_axis)), flush=True)
# USD's unauthored unit defaults to 0.01. Apply it exactly once on both Blender versions.
options = dict(filepath=src, scale=mpu)
if 'apply_unit_conversion_scale' in bpy.ops.wm.usd_import.get_rna_type().properties:
    options['apply_unit_conversion_scale'] = False
bpy.ops.wm.usd_import(**options)
meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
count = 0
for obj in meshes:
    obj.data.calc_loop_triangles()
    count += len(obj.data.loop_triangles)
if count > max_triangles:
    for obj in meshes:
        modifier = obj.modifiers.new(name='Keyif triangle budget', type='DECIMATE')
        modifier.decimate_type = 'COLLAPSE'
        modifier.ratio = 0.98 * max_triangles / count
for img in bpy.data.images:
    if img.type in {'RENDER_RESULT', 'COMPOSITING'}:
        continue
    width, height = img.size
    if max(width, height) > max_texture_px:
        ratio = max_texture_px / max(width, height)
        img.scale(max(1, int(width * ratio)), max(1, int(height * ratio)))
        img.pack()
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True, export_image_format='JPEG')
`;

export async function usdzToGlb(usdz: Buffer): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError('USDZ uploads need the 3D converter, which is not available here. Upload a GLB instead.', 'USDZ_SOURCE_UNAVAILABLE');
  }
  return blenderConvert(usdz, 'usdz', 'glb', USDZ_IMPORT_SCRIPT, 'USDZ_SOURCE_CONVERSION',
    [String(config.ASSET_MAX_TRIANGLES), String(config.ASSET_MAX_TEXTURE_PX)]);
}

const USDZ_SCRIPT = `
import bpy, sys, os
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
# Quick Look cannot read WebP or other non-PNG/JPEG texture formats.
for index, image in enumerate(bpy.data.images):
    if image.type in {'RENDER_RESULT', 'COMPOSITING'}:
        continue
    extension = os.path.splitext(image.filepath)[1].lower()
    if image.file_format not in {'PNG', 'JPEG'} or extension not in {'.png', '.jpg', '.jpeg'}:
        image.file_format = 'PNG'
        image.filepath_raw = os.path.join(os.path.dirname(dst), 'texture_' + str(index) + '.png')
        image.save()
        if image.packed_file:
            image.unpack(method='REMOVE')
        image.reload()
bpy.context.scene.unit_settings.scale_length = 1.0
options = dict(filepath=dst, convert_orientation=True, export_global_forward_selection='NEGATIVE_Z', export_global_up_selection='Y')
# Blender 4.2 derives metersPerUnit from scene units; 5.x also exposes this setting.
if 'meters_per_unit' in bpy.ops.wm.usd_export.get_rna_type().properties:
    options['meters_per_unit'] = 1.0
bpy.ops.wm.usd_export(**options)
`;

/** Immutable public objects and the app's URL cache must change when the content changes. */
export function usdzObjectKey(assetId: string, productId: string, usdz: Buffer): string {
  const hash = createHash('sha256').update(usdz).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.${hash}.usdz`;
}

/** Full GLBs are immutable: identical content reuses a key, new bytes get a new URL. */
export function fullGlbObjectKey(assetId: string, productId: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.${hash}.glb`;
}

/** Mobile GLBs are immutable too: identical content reuses a key, new bytes get a new URL. */
export function mobileGlbObjectKey(assetId: string, productId: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.mobile.${hash}.glb`;
}

/** Blender imports glTF into Z-up internally; explicitly export Y-up, in metres. */
export async function glbToUsdz(glb: Buffer): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError('USDZ conversion is unavailable.', 'USDZ_UNAVAILABLE', false);
  }
  return blenderConvert(glb, 'glb', 'usdz', USDZ_SCRIPT, 'USDZ_CONVERSION');
}

async function blenderConvert(input: Buffer, from: string, to: string, python: string, code: string, extraArgs: string[] = []): Promise<Buffer> {
  const dir = await mkdtemp(join(resolve(config.WORKER_TMP_DIR), `${from}-`));
  try {
    const src = join(dir, `model.${from}`);
    const dst = join(dir, `model.${to}`);
    const script = join(dir, 'convert.py');
    await writeFile(src, input);
    await writeFile(script, python);
    const args = ['--background', '--python', script, '--', src, dst, ...extraArgs];
    let stdout: string;
    if (config.BLENDER_MODE === 'local') {
      ({ stdout } = await execFileAsync('blender', args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }));
    } else {
      ({ stdout } = await execFileAsync(
        'docker',
        ['run', '--rm', '--network', 'none', '-v', `${dir}:/work`, config.BLENDER_DOCKER_IMAGE, 'blender', '--background', '--python', '/work/convert.py', '--', `/work/model.${from}`, `/work/model.${to}`, ...extraArgs],
        { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
      ));
    }
    for (const line of (stdout ?? '').split('\n')) if (line.startsWith('KEYIF_USDZ_SOURCE ')) console.info(line);
    return await readFile(dst);
  } catch (err) {
    if (err instanceof ConversionError) throw err;
    throw new ConversionError(`${from.toUpperCase()} could not be converted to ${to.toUpperCase()}: ${(err as Error).message.split('\n')[0]}`, code);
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
