/** Read-only, explicit-root inspection. No environment/config/client imports. */
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { requireEmbeddedGlb } from './glb-budget.js';
import { inspectionError } from './errors.js';
import sharp from 'sharp';
import {
  byteCompare,
  DEFAULT_LIMITS,
  isGlassMaterialName,
  sha256,
  safeRelativePath,
  type AssetFacts,
  type ImageFacts,
} from '@keyif/catalog-manifest';
import { getBounds } from '@gltf-transform/functions';
import { readGlb, inspectGlb, computeBounds } from '../glb.js';

export const DEFAULT_READ_CAP = DEFAULT_LIMITS.maxFileBytes + 1024 * 1024; // 5 MiB primary budget + bounded inspection margin
export const MAX_INPUT_PIXELS = 40_000_000;
export interface InspectionOptions {
  hardReadCap?: number;
  maxInputPixels?: number;
  timeoutMs?: number;
  /**
   * CV2-16d1: also measure mesh/material names and the glass primitive count. Opening loader only: every other caller leaves it off, so
   * the facts (and the record hashes built from them) of ABO/SAM/A09 inspections stay byte-identical.
   */
  names?: boolean;
  /**
   * CV2-16g1b: also measure the glTF nodes (real names, mesh, whether the transform is the identity, world bounds): `nodeFacts`. For a set with a node contract
   * only (g1b); every other caller leaves it off so their facts stay byte-identical.
   */
  nodes?: boolean;
}
async function readUnderRootUnchecked(
  root: string,
  path: string,
  options: InspectionOptions = {},
): Promise<Buffer> {
  if (!safeRelativePath(path)) throw new Error('unsafe_path');
  const cap = options.hardReadCap ?? DEFAULT_READ_CAP;
  if (!Number.isSafeInteger(cap) || cap <= 0 || cap > 256 * 1024 * 1024)
    throw new Error('invalid_read_cap');
  const canonicalRoot = await realpath(root);
  const rootStat = await lstat(canonicalRoot);
  if (!rootStat.isDirectory()) throw new Error('invalid_root');
  let candidate = canonicalRoot;
  for (const part of path.split('/')) {
    candidate = resolve(candidate, part);
    const stat = await lstat(candidate);
    if (stat.isSymbolicLink()) throw new Error('symlink_not_allowed');
    if (candidate === resolve(canonicalRoot, path) && !stat.isFile())
      throw new Error('not_regular_file');
    if (candidate === resolve(canonicalRoot, path) && stat.nlink > 1)
      throw new Error('hardlink_not_allowed');
    if (candidate !== resolve(canonicalRoot, path) && !stat.isDirectory())
      throw new Error('invalid_directory');
  }
  const beneath = (file: string) => {
    const rel = relative(canonicalRoot, file);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  if (!beneath(await realpath(candidate))) throw new Error('root_escape');
  const handle = await open(
    candidate,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('not_regular_file');
    if (stat.nlink > 1) throw new Error('hardlink_not_allowed');
    if (stat.size > cap) throw new Error('read_cap_exceeded');
    const resolved = await realpath(candidate);
    const named = await lstat(resolved);
    if (!beneath(resolved) || named.ino !== stat.ino || named.dev !== stat.dev)
      throw new Error('file_changed');
    // Reading at most cap+1 also bounds a file that grows after fstat.
    const buffer = Buffer.alloc(Math.min(cap + 1, stat.size + 1));
    let total = 0;
    while (total < buffer.length) {
      const read = await handle.read(buffer, total, buffer.length - total, total);
      if (!read.bytesRead) break;
      total += read.bytesRead;
    }
    const after = await handle.stat();
    if (after.size > cap) throw new Error('read_cap_exceeded');
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || total !== stat.size)
      throw new Error('file_changed');
    return buffer.subarray(0, total);
  } finally {
    await handle.close();
  }
}
export async function readUnderRoot(
  root: string,
  path: string,
  options: InspectionOptions = {},
): Promise<Buffer> {
  try {
    return await readUnderRootUnchecked(root, path, options);
  } catch (error) {
    throw inspectionError(error);
  }
}
/** Check signatures before handing bytes to any image decoder, regardless of extension/MIME. */
function hasRasterMagic(bytes: Uint8Array): boolean {
  return (
    (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (bytes.length >= 8 &&
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) ||
    (bytes.length >= 12 &&
      [0x52, 0x49, 0x46, 0x46].every((b, i) => bytes[i] === b) &&
      [0x57, 0x45, 0x42, 0x50].every((b, i) => bytes[i + 8] === b))
  );
}
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
/** The nodes of a document: real names in file order, the mesh name, identity (a scene root without a transform) and the world bounds (zeros without a mesh). */
function nodeFactsOf(
  doc: Awaited<ReturnType<typeof readGlb>>,
): NonNullable<AssetFacts['nodeFacts']> {
  return doc
    .getRoot()
    .listNodes()
    .map((node) => {
      const mesh = node.getMesh();
      const bounds = mesh ? getBounds(node) : { min: [0, 0, 0], max: [0, 0, 0] };
      const t = node.getTranslation();
      const r = node.getRotation();
      const sc = node.getScale();
      const identity =
        node.getParentNode() === null &&
        t.every((v) => v === 0) &&
        r[0] === 0 &&
        r[1] === 0 &&
        r[2] === 0 &&
        r[3] === 1 &&
        sc.every((v) => v === 1);
      return {
        name: node.getName(),
        mesh: mesh ? mesh.getName() : null,
        identity,
        min: bounds.min.map(round6) as [number, number, number],
        max: bounds.max.map(round6) as [number, number, number],
      };
    });
}
export async function inspectModelInProcess(
  root: string,
  path: string,
  options: InspectionOptions = {},
): Promise<AssetFacts> {
  return inspectModelBuffer(await readUnderRoot(root, path, options), path, options);
}
/**
 * Same measurement over bytes the caller already holds (CV2-05b-3: members of a verified bundle). The size
 * cap applies exactly as for a file read; behaviour is otherwise identical to `inspectModelInProcess`.
 */
export async function inspectModelBuffer(
  buffer: Buffer,
  path: string,
  options: InspectionOptions = {},
): Promise<AssetFacts> {
  if (buffer.length > (options.hardReadCap ?? DEFAULT_READ_CAP))
    throw inspectionError(new Error('read_cap_exceeded'));
  requireEmbeddedGlb(buffer);
  const doc = await readGlb(buffer);
  // Bound embedded texture decoding before the existing report helper reads metadata.
  let unreadableTexture = false;
  for (const texture of doc.getRoot().listTextures()) {
    const image = texture.getImage();
    if (!image) {
      unreadableTexture = true;
      continue;
    }
    if (!hasRasterMagic(image)) throw new Error('texture_format_unsupported');
    try {
      await sharp(Buffer.from(image), {
        limitInputPixels: options.maxInputPixels ?? MAX_INPUT_PIXELS,
      }).metadata();
    } catch {
      unreadableTexture = true;
    }
  }
  const report = await inspectGlb(doc);
  const primitives = doc
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives());
  // CV2-16d1: names measured from the file (sorted, de-duplicated). Glass = a primitive whose MATERIAL name starts with `Glass`.
  const names = (values: (string | null | undefined)[]) =>
    [...new Set(values.filter((v): v is string => !!v))].sort(byteCompare);
  const primitiveMaterialNames = names(primitives.map((p) => p.getMaterial()?.getName()));
  return {
    path,
    sha256: sha256(buffer),
    bytes: buffer.length,
    triangles: report.triangleCount,
    maxTexturePx: Number.isFinite(report.maxTextureSize) ? report.maxTextureSize : 0,
    unreadableTexture: unreadableTexture || !Number.isFinite(report.maxTextureSize),
    pbr: {
      everyPrimitiveHasMaterial: primitives.every((p) => !!p.getMaterial()),
      unlit: doc
        .getRoot()
        .listMaterials()
        .some((m) => !!m.getExtension('KHR_materials_unlit')),
      materialCount: doc.getRoot().listMaterials().length,
      primitiveCount: primitives.length,
    },
    bounds: computeBounds(doc),
    origin: 'measured_bounds',
    ...(options.names
      ? {
          meshNames: names(
            doc
              .getRoot()
              .listMeshes()
              .map((m) => m.getName()),
          ),
          materialNames: names(
            doc
              .getRoot()
              .listMaterials()
              .map((m) => m.getName()),
          ),
          primitiveMaterialNames,
          glassPrimitiveCount: primitives.filter((p) =>
            isGlassMaterialName(p.getMaterial()?.getName() ?? ''),
          ).length,
        }
      : {}),
    ...(options.nodes ? { nodeFacts: nodeFactsOf(doc) } : {}),
  };
}
export async function inspectImageInProcess(
  root: string,
  path: string,
  role: ImageFacts['role'],
  options: InspectionOptions = {},
): Promise<Omit<ImageFacts, 'licence'>> {
  // The decoded format is for the importer only; the inspector's output schema is strict.
  const { format: _format, ...facts } = await inspectImageBuffer(
    await readUnderRoot(root, path, options),
    path,
    role,
    options,
  );
  return facts;
}
/** Same image measurement over caller-held bytes; also reports the decoded format (jpeg|png|webp). */
export async function inspectImageBuffer(
  buffer: Buffer,
  path: string,
  role: ImageFacts['role'],
  options: InspectionOptions = {},
): Promise<Omit<ImageFacts, 'licence'> & { format: string }> {
  if (!hasRasterMagic(buffer)) throw new Error('image_format_unsupported');
  const meta = await sharp(buffer, {
    limitInputPixels: options.maxInputPixels ?? MAX_INPUT_PIXELS,
  }).metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format ?? ''))
    throw new Error('image_format_unsupported');
  if (!meta.width || !meta.height) throw new Error('invalid_image');
  return {
    path,
    sha256: sha256(buffer),
    bytes: buffer.length,
    width: meta.width,
    height: meta.height,
    role,
    format: meta.format!,
  };
}
/** Stage every output before publication; reserve final names to prevent overwrite races. */
async function writeOutputsUnchecked(outputs: { path: string; content: string }[]): Promise<void> {
  const targets = await Promise.all(
    outputs.map(async (row) => ({
      ...row,
      path: resolve(await realpath(dirname(row.path)), basename(row.path)),
    })),
  );
  if (new Set(targets.map((r) => r.path)).size !== targets.length)
    throw new Error('output_paths_conflict');
  for (const row of targets) {
    try {
      await lstat(row.path);
      throw new Error('output_exists');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw inspectionError(error);
    }
  }
  const temps: string[] = [];
  const owned = new Map<string, { ino: number; dev: number }>();
  const remember = async (path: string) => {
    const s = await lstat(path);
    owned.set(path, { ino: s.ino, dev: s.dev });
  };
  try {
    for (const row of targets) {
      const temp = resolve(dirname(row.path), `.${basename(row.path)}.${randomUUID()}.tmp`);
      const handle = await open(
        temp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      temps.push(temp);
      try {
        await handle.writeFile(row.content);
      } finally {
        await handle.close();
      }
    }
    for (const row of targets) {
      const h = await open(
        row.path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await remember(row.path);
      } finally {
        await h.close();
      }
    }
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      const s = await lstat(row.path);
      const expected = owned.get(row.path)!;
      if (s.ino !== expected.ino || s.dev !== expected.dev) throw new Error('output_changed');
      await rename(temps[i]!, row.path);
      await remember(row.path);
    }
  } catch (error) {
    for (const [path, expected] of owned) {
      const s = await lstat(path).catch(() => null);
      if (s?.ino === expected.ino && s.dev === expected.dev) await unlink(path);
    }
    throw inspectionError(error);
  } finally {
    for (const path of temps) await unlink(path).catch(() => undefined);
  }
}
export async function writeExclusive(path: string, content: string): Promise<void> {
  await writeOutputs([{ path, content }]);
}

export async function writeOutputs(outputs: { path: string; content: string }[]): Promise<void> {
  try {
    await writeOutputsUnchecked(outputs);
  } catch (error) {
    throw inspectionError(error);
  }
}
