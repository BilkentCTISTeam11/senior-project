import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

/**
 * CV2-05f S1f: policy-independent numeric features of a primary GLB (no verdict, no human view)
 * plus a 64-bit dHash of every catalogue photo. Runs inside the pinned worker image, read-only on
 * its inputs, writing one exclusive output directory. Verdicts are applied later by the S5 builder.
 */
export const VERSION = 'cv2-05f-front-features-v1';
export const ROW_SCHEMA = 'keyif.cv2-05f-front-features/1';
export const HASH_SCHEMA = 'keyif.cv2-05f-image-hashes/1';
export const PROFILE_BINS = 8;
export const MAX_BYTES = 128 * 1024 ** 2;
export const PIN = Object.freeze({
  imageId: 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac',
  workerModule: '/app/worker/dist/glb.js',
  workerSha256: '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9',
  exports: Object.freeze([
    'buildMobileDerivative',
    'buildParametricBox',
    'computeBounds',
    'computeHeightMap',
    'inspectGlb',
    'normalizeGlb',
    'readGlb',
    'validateGlb',
    'writeGlb',
  ]),
});
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (code) => {
  throw Error(code);
};
export const stable = (value) =>
  JSON.stringify(value, (_key, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) fail('NONFINITE_JSON');
    return v && Object.getPrototypeOf(v) === Object.prototype
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v;
  });
const validId = (s) =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s) && s !== '.' && s !== '..';
const validHash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
/** Nine decimals keep the rows byte-stable across platforms. */
const round = (x) => (Object.is(x, -0) || Math.abs(x) < 5e-10 ? 0 : Number(x.toFixed(9)));

/**
 * `triangles` is a flat array of world-space vertices (9 numbers per triangle, glTF Y-up). Area
 * weighted: c = (mean z - bbox centre z) / depth overall and over the upper / lower half by
 * centroid height; `profile_z` is the share of triangle area in each of 8 equal z bins.
 */
export function computeFeatures(triangles) {
  if (!triangles || triangles.length === 0 || triangles.length % 9) fail('NO_TRIANGLES');
  let zMin = Infinity,
    zMax = -Infinity,
    yMin = Infinity,
    yMax = -Infinity;
  for (let i = 0; i < triangles.length; i += 3) {
    const y = triangles[i + 1],
      z = triangles[i + 2];
    if (![triangles[i], y, z].every(Number.isFinite)) fail('NONFINITE_POSITION');
    zMin = Math.min(zMin, z);
    zMax = Math.max(zMax, z);
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  }
  const depth = zMax - zMin,
    height = yMax - yMin;
  if (!(depth > 1e-9) || !(height > 1e-9)) fail('DEGENERATE_GEOMETRY');
  const zc = (zMin + zMax) / 2,
    yc = (yMin + yMax) / 2;
  const sums = { all: [0, 0], top: [0, 0], bottom: [0, 0] };
  const bins = new Array(PROFILE_BINS).fill(0);
  let count = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    const t = triangles.subarray ? triangles.subarray(i, i + 9) : triangles.slice(i, i + 9);
    const ux = t[3] - t[0],
      uy = t[4] - t[1],
      uz = t[5] - t[2],
      vx = t[6] - t[0],
      vy = t[7] - t[1],
      vz = t[8] - t[2];
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!(area > 0)) continue;
    count++;
    const cy = (t[1] + t[4] + t[7]) / 3,
      cz = (t[2] + t[5] + t[8]) / 3;
    for (const key of ['all', cy > yc ? 'top' : 'bottom']) {
      sums[key][0] += area;
      sums[key][1] += area * cz;
    }
    bins[
      Math.min(PROFILE_BINS - 1, Math.max(0, Math.floor(((cz - zMin) / depth) * PROFILE_BINS)))
    ] += area;
  }
  if (!(sums.all[0] > 0)) fail('DEGENERATE_GEOMETRY');
  const offset = ([area, moment]) => (area > 0 ? (moment / area - zc) / depth : 0);
  return {
    triangles: count,
    area: round(sums.all[0]),
    depth: round(depth),
    height: round(height),
    c: round(offset(sums.all)),
    c_top: round(offset(sums.top)),
    c_bottom: round(offset(sums.bottom)),
    profile_z: bins.map((v) => round(v / sums.all[0])),
  };
}

/** World-space triangles of a decoded glTF-Transform document (the pinned worker's `readGlb`). */
export function extractTriangles(doc) {
  const out = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    if (!m || m.length !== 16 || !m.every(Number.isFinite)) fail('NONFINITE_TRANSFORM');
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() !== 4) fail('NON_TRIANGLE_PRIMITIVE');
      const position = primitive.getAttribute('POSITION');
      if (!position || position.getType() !== 'VEC3') fail('POSITION_MISSING');
      const indices = primitive.getIndices(),
        count = indices ? indices.getCount() : position.getCount();
      if (count % 3) fail('INVALID_INDEX');
      const vertex = [0, 0, 0];
      const at = (n) => {
        const index = indices ? indices.getScalar(n) : n;
        if (!Number.isInteger(index) || index < 0 || index >= position.getCount())
          fail('INVALID_INDEX');
        position.getElement(index, vertex);
        const [x, y, z] = vertex;
        out.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        );
      };
      for (let n = 0; n < count; n++) at(n);
    }
  }
  return Float64Array.from(out);
}

/** 64-bit difference hash from a 9 x 8 grayscale raster (row-major, 72 bytes); 16 hex digits. */
export function dhash(pixels) {
  if (!pixels || pixels.length !== 72) fail('DHASH_INPUT');
  let bits = 0n;
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      bits = (bits << 1n) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1] ? 1n : 0n);
  return bits.toString(16).padStart(16, '0');
}
export function hamming(a, b) {
  if (!/^[0-9a-f]{16}$/.test(a) || !/^[0-9a-f]{16}$/.test(b)) fail('DHASH_INPUT');
  let x = BigInt('0x' + a) ^ BigInt('0x' + b),
    n = 0;
  for (; x; x >>= 1n) n += Number(x & 1n);
  return n;
}

/** One row: the geometry row (its exact bytes are the S2 `view_receipt_sha256`) and the image hashes. */
export async function processRow(w, row, sharp) {
  if (
    row?.schema_version !== 1 ||
    !validId(row.source_id) ||
    !path.isAbsolute(row.source_path ?? '') ||
    !validHash(row.input_sha256)
  )
    fail('INPUT_CONTRACT');
  const bytes = await fs.readFile(row.source_path);
  if (bytes.length > MAX_BYTES || hash(bytes) !== row.input_sha256)
    fail('INPUT_HASH_OR_SIZE_MISMATCH');
  const features = computeFeatures(extractTriangles(await w.readGlb(bytes)));
  const geometry = {
    schema: ROW_SCHEMA,
    version: VERSION,
    source_id: row.source_id,
    input_sha256: row.input_sha256,
    axes: 'glTF Y-up metres; front +Z is the convention, not a measurement',
    ...features,
  };
  const images = [];
  for (const image of row.images ?? []) {
    if (!path.isAbsolute(image.path ?? '') || !validHash(image.sha256)) fail('INPUT_CONTRACT');
    const raw = await fs.readFile(image.path);
    if (hash(raw) !== image.sha256) fail('INPUT_HASH_OR_SIZE_MISMATCH');
    const pixels = await sharp(raw)
      .rotate()
      .grayscale()
      .resize(9, 8, { fit: 'fill' })
      .raw()
      .toBuffer();
    images.push({ path: image.path, sha256: image.sha256, dhash: dhash(pixels) });
  }
  return {
    geometry,
    hashes: { schema: HASH_SCHEMA, version: VERSION, source_id: row.source_id, images },
  };
}

async function atomic(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp',
    f = await fs.open(temp, 'wx');
  try {
    await f.writeFile(bytes);
    await f.sync();
  } finally {
    await f.close();
  }
  try {
    await fs.link(temp, file);
  } finally {
    await fs.unlink(temp);
  }
}

export async function run(inputFile, outputDir, moduleFile, pinFile, options = {}) {
  const pinned = options.pin ?? PIN;
  const rows = (await fs.readFile(inputFile, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const ids = new Set();
  for (const row of rows) {
    if (!validId(row?.source_id) || ids.has(row.source_id)) fail('INPUT_CONTRACT');
    ids.add(row.source_id);
  }
  const module = await fs.realpath(moduleFile),
    pin = JSON.parse(await fs.readFile(pinFile, 'utf8'));
  if (
    pin.imageId !== pinned.imageId ||
    pin.workerModule !== pinned.workerModule ||
    pin.workerSha256 !== pinned.workerSha256 ||
    !isDeepStrictEqual([...(pin.exports ?? [])].sort(), [...pinned.exports].sort()) ||
    hash(await fs.readFile(module)) !== pinned.workerSha256
  )
    fail('RUNTIME_PIN_MISMATCH');
  const w = await import(pathToFileURL(module));
  if (!isDeepStrictEqual(Object.keys(w).sort(), [...pinned.exports].sort()))
    fail('RUNTIME_EXPORTS_MISMATCH');
  const sharp = options.sharp ?? createRequire(module)('sharp');
  const tool = hash(await fs.readFile(fileURLToPath(import.meta.url)));
  const parent = await fs.realpath(path.dirname(path.resolve(outputDir))),
    out = path.join(parent, path.basename(outputDir));
  await fs.mkdir(out); // exclusive: never overwrite or resume
  const results = [];
  for (const row of rows) {
    let entry;
    try {
      const { geometry, hashes } = await processRow(w, row, sharp);
      const geometryBytes = Buffer.from(stable(geometry) + '\n'),
        hashBytes = Buffer.from(stable(hashes) + '\n');
      await atomic(path.join(out, `${row.source_id}.front-features.json`), geometryBytes);
      await atomic(path.join(out, `${row.source_id}.image-hashes.json`), hashBytes);
      entry = {
        source_id: row.source_id,
        status: 'features_ready',
        features_sha256: hash(geometryBytes),
        image_hashes_sha256: hash(hashBytes),
      };
    } catch (error) {
      entry = {
        source_id: row.source_id,
        status: 'decode_failure',
        reason: String(error.message ?? error).slice(0, 120),
      };
    }
    results.push({ ...entry, terminal: true, tool_sha256: tool, version: VERSION });
  }
  results.sort((a, b) => (a.source_id < b.source_id ? -1 : 1));
  await atomic(path.join(out, 'results.jsonl'), results.map((r) => stable(r)).join('\n') + '\n');
  return results;
}

async function main() {
  const args = process.argv.slice(2),
    o = {};
  for (let i = 0; i < args.length; i += 2) {
    if (
      !['--input', '--output', '--worker-module', '--runtime-receipt'].includes(args[i]) ||
      !args[i + 1] ||
      o[args[i]]
    )
      fail('CLI_ARGUMENTS');
    o[args[i]] = args[i + 1];
  }
  if (Object.keys(o).length !== 4) fail('CLI_ARGUMENTS');
  const results = await run(
    o['--input'],
    o['--output'],
    o['--worker-module'],
    o['--runtime-receipt'],
  );
  console.log(
    stable({
      count: results.length,
      features_ready: results.filter((r) => r.status === 'features_ready').length,
    }),
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
