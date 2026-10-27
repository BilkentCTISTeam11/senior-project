import { Buffer } from 'node:buffer';
import process from 'node:process';
import console from 'node:console';
import { serialize, deserialize } from 'node:v8';
/** CV2-05a7: owner-approved uniform scale only; no percentage admission policy. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
export const RECIPE = 'cv2-05a7-explicit-uniform-v1';
export const FIT_SHA = '4fe5df0f7eb3d40c4bbf6bf6ae3da1efb0345428f126511457c5e722c83fd946';
export const EQUIVALENTS_SHA = 'bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2';
const AXES = ['width', 'depth', 'height'];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const need = (ok, code) => {
  if (!ok) throw Error(code);
};
export async function safe(file) {
  const absolute = path.resolve(file);
  need(!absolute.split(path.sep).includes('renoda-veri'), 'FORBIDDEN_PATH');
  for (let current = absolute; current !== path.dirname(current); current = path.dirname(current)) {
    try {
      need(!(await fs.lstat(current)).isSymbolicLink(), 'SYMLINK_PATH');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return absolute;
}
async function checked(file, expected) {
  const bytes = await fs.readFile(await safe(file));
  need(sha(bytes) === expected, 'HASH_MISMATCH');
  return bytes;
}
export async function loadFit(file) {
  await checked(file, FIT_SHA);
  const module = await import(pathToFileURL(await safe(file)));
  await checked(file, FIT_SHA);
  return module;
}
/**
 * The glTF writer may regroup buffer views and renumber accessors. Compare accessors by full
 * content row (data hash included): primitives point at that row, the list is a sorted multiset.
 */
export function canonicalSnapshot(snapshot) {
  const rows = (snapshot.accessors ?? []).map((accessor) =>
    JSON.stringify(Object.entries(accessor).sort(([a], [b]) => (a < b ? -1 : 1))),
  );
  const canonical = deserialize(serialize(snapshot)),
    row = (index) =>
      Number.isInteger(index) && index >= 0 && index < rows.length
        ? rows[index]
        : { unresolved: index };
  const remap = (attributes) => {
    for (const key of Object.keys(attributes)) attributes[key] = row(attributes[key]);
  };
  for (const mesh of canonical.meshes ?? [])
    for (const primitive of mesh.primitives ?? []) {
      remap(primitive.attributes ?? {});
      for (const target of primitive.targets ?? []) remap(target);
      if ('indices' in primitive) primitive.indices = row(primitive.indices);
    }
  if (canonical.accessors) canonical.accessors = [...rows].sort();
  return canonical;
}
/** Key-sorted serialisation: receipt hashes must not depend on JSON key order. */
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  return value;
}
const contentHash = (fit, snapshot) => fit.sha256(Buffer.from(JSON.stringify(stable(snapshot))));
function near(a, b) {
  return Number.isFinite(a) && Math.abs(a - b) <= Math.max(1e-7, Math.abs(b) * 1e-6);
}
function attachment(bounds, mount) {
  need(['floor', 'wall'].includes(mount), 'UNRESOLVED_METADATA');
  const axis = mount === 'floor' ? 1 : 2;
  const sides = (mount === 'floor' ? ['min'] : ['min', 'max']).filter(
    (side) => Math.abs(bounds[side][axis]) <= 1e-4,
  );
  need(sides.length === 1, 'UNRESOLVED_ATTACHMENT_PLANE');
  return {
    axis: mount === 'floor' ? 'Y' : 'Z',
    side: sides[0],
    coordinate: bounds[sides[0]][axis],
  };
}
export async function transform(bytes, input, worker, fit, equivalent) {
  need(
    input.scale === equivalent.scale && input.scale >= 0.5 && input.scale <= 2,
    'UNAPPROVED_SCALE',
  );
  const raw = fit.parseGlb(bytes);
  fit.supported(raw);
  const snapshot = canonicalSnapshot(fit.contentSnapshot(raw)),
    doc = await worker.readGlb(bytes),
    source = fit.geometry(doc, worker);
  need(
    AXES.every(
      (axis) => Math.abs(source.dimensions[axis] - equivalent.modelDims[axis]) <= 0.0006 + 1e-9,
    ),
    'SOURCE_MODEL_DIMS_MISMATCH',
  );
  const anchor = attachment(source.bounds, input.mount),
    scene = doc.getRoot().getDefaultScene();
  const children = [...scene.listChildren()],
    wrapper = doc
      .createNode('cv2-05a7-uniform-scale')
      .setScale([input.scale, input.scale, input.scale]);
  for (const child of children) {
    scene.removeChild(child);
    wrapper.addChild(child);
  }
  scene.addChild(wrapper);
  const output = Buffer.from(await worker.writeGlb(doc));
  const finalRaw = fit.parseGlb(output);
  fit.supported(finalRaw);
  const compare = { ...finalRaw, json: deserialize(serialize(finalRaw.json)) },
    nodes = compare.json.nodes,
    added = nodes.pop();
  need(
    nodes.length === raw.json.nodes.length &&
      isDeepStrictEqual(compare.json.scenes[0].nodes, [nodes.length]) &&
      isDeepStrictEqual(added, {
        name: 'cv2-05a7-uniform-scale',
        scale: [input.scale, input.scale, input.scale],
        children: raw.json.scenes[0].nodes,
      }),
    'WRAPPER_PRESERVATION_FAILURE',
  );
  compare.json.scenes[0].nodes = raw.json.scenes[0].nodes;
  const outputSnapshot = canonicalSnapshot(fit.contentSnapshot(compare));
  need(isDeepStrictEqual(snapshot, outputSnapshot), 'CONTENT_PRESERVATION_FAILURE');
  const final = fit.geometry(await worker.readGlb(output), worker);
  for (const side of ['min', 'max'])
    for (let i = 0; i < 3; i++)
      need(
        near(final.bounds[side][i], source.bounds[side][i] * input.scale),
        'OUTPUT_BOUNDS_MISMATCH',
      );
  for (let i = 0; i < source.nodes.length; i++)
    need(
      isDeepStrictEqual(final.nodes[i], {
        ...source.nodes[i],
        parent: source.nodes[i].parent ?? source.nodes.length,
      }),
      'NODE_TRANSFORM_OR_PARENT_CHANGED',
    );
  const finalAnchor = attachment(final.bounds, input.mount);
  need(
    finalAnchor.side === anchor.side &&
      near(finalAnchor.coordinate, anchor.coordinate * input.scale),
    'ATTACHMENT_CHANGED',
  );
  const measured_mm = Object.fromEntries(
    AXES.map((axis) => [axis, Math.round(final.dimensions[axis] * 1000)]),
  );
  const delta_mm = Object.fromEntries(
    AXES.map((axis) => [axis, measured_mm[axis] - Math.round(equivalent.finalDims[axis] * 1000)]),
  );
  if (!Object.values(delta_mm).every((delta) => Math.abs(delta) <= 2))
    throw Object.assign(Error('FINAL_IDENTITY_MISMATCH'), { measured_mm, delta_mm });
  return {
    output,
    status: 'staged',
    source,
    final,
    anchor,
    final_anchor: finalAnchor,
    measured_mm,
    delta_mm,
    residual: Object.fromEntries(
      AXES.map((axis) => [axis, final.dimensions[axis] / equivalent.equivalent[axis] - 1]),
    ),
    preservation: {
      accessors_mesh_materials_images: true,
      source_content_sha256: contentHash(fit, snapshot),
      output_content_sha256: contentHash(fit, outputSnapshot),
    },
  };
}
/** Receipt dimensions, not rounded listing dimensions, choose the only allowed input basis. */
export function sourceBasis(receipt, equivalent) {
  const matches = (dimensions) =>
    AXES.every(
      (axis) =>
        Number.isFinite(dimensions?.[axis]) &&
        Math.abs(dimensions[axis] - equivalent.modelDims[axis]) <= 0.0006 + 1e-9,
    );
  if (
    equivalent.id === 'toaster-oven' &&
    receipt.status === 'staged' &&
    matches(receipt.final?.dimensions)
  )
    return { source_basis: 'a02_staged', path: receipt.output.path, sha256: receipt.output.sha256 };
  need(matches(receipt.source?.dimensions), 'SOURCE_MODEL_DIMS_MISMATCH');
  return { source_basis: 'a02_source', path: receipt.source_path, sha256: receipt.input_sha256 };
}
export async function run(inputFile, out, fitFile, equivalentsFile, workerFile, runtimeFile) {
  const selfFile = fileURLToPath(import.meta.url),
    selfHash = sha(await fs.readFile(selfFile));
  const fit = await loadFit(fitFile),
    equivalents = JSON.parse(await checked(equivalentsFile, EQUIVALENTS_SHA));
  const input = JSON.parse(await fs.readFile(await safe(inputFile))),
    equivalent = equivalents.items.find((item) => item.id === input.source_id);
  need(equivalent && ['a02_source', 'a02_staged'].includes(input.source_basis), 'INPUT_CONTRACT');
  const a02Bytes = await checked(input.a02_receipt_path, input.a02_receipt_sha256),
    a02 = JSON.parse(a02Bytes);
  need(
    a02.tool_sha256 === FIT_SHA &&
      a02.source_id === input.source_id &&
      input.mount === a02.metadata.mount,
    'A02_RECEIPT_LINEAGE',
  );
  const basis = sourceBasis(a02, equivalent);
  need(
    basis.source_basis === input.source_basis &&
      basis.path === input.source_path &&
      basis.sha256 === input.input_sha256,
    'SOURCE_BASIS_MISMATCH',
  );
  if (basis.source_basis === 'a02_staged')
    await fit.verifyReceipt(path.dirname(await safe(input.a02_receipt_path)));
  const source = await checked(input.source_path, input.input_sha256),
    pin = JSON.parse(await fs.readFile(await safe(runtimeFile)));
  need(
    pin.workerSha256 === '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9' &&
      pin.workerModule === '/app/worker/dist/glb.js' &&
      pin.imageId === 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac',
    'RUNTIME_PIN_MISMATCH',
  );
  await checked(workerFile, pin.workerSha256);
  const worker = await import(pathToFileURL(await safe(workerFile)));
  need(
    isDeepStrictEqual(Object.keys(worker).sort(), [...pin.exports].sort()),
    'RUNTIME_EXPORT_MISMATCH',
  );
  out = await safe(out);
  const parent = await fs.realpath(path.dirname(out));
  out = path.join(parent, path.basename(out));
  for (const file of [
    inputFile,
    fitFile,
    equivalentsFile,
    workerFile,
    runtimeFile,
    input.source_path,
    input.a02_receipt_path,
    fileURLToPath(import.meta.url),
  ]) {
    const directory = path.dirname(await safe(file));
    need(
      out !== directory &&
        !out.startsWith(directory + path.sep) &&
        !directory.startsWith(out + path.sep),
      'INPUT_OUTPUT_OVERLAP',
    );
  }
  await fs.mkdir(out, { mode: 0o700 });
  let result;
  try {
    result = await transform(source, input, worker, fit, equivalent);
  } catch (error) {
    result = {
      status: 'quarantined', reason: error.message,
      ...(error.measured_mm ? { measured_mm: error.measured_mm, delta_mm: error.delta_mm } : {}),
    };
  }
  await checked(input.source_path, input.input_sha256);
  await checked(input.a02_receipt_path, input.a02_receipt_sha256);
  await checked(workerFile, pin.workerSha256);
  await checked(fitFile, FIT_SHA);
  await checked(equivalentsFile, EQUIVALENTS_SHA);
  await checked(selfFile, selfHash);
  const { output, ...evidence } = result;
  const receipt = {
    schema_version: 1,
    recipe_version: RECIPE,
    source_id: input.source_id,
    ...evidence,
    terminal: true,
    import_ready: false,
    source_path: basis.path,
    input_sha256: basis.sha256,
    source_basis: basis.source_basis,
    scale: input.scale,
    equivalents_sha256: EQUIVALENTS_SHA,
    tool_sha256: selfHash,
    fit_nominal_sha256: FIT_SHA,
    output: output
      ? { path: path.join(out, 'staged.glb'), sha256: sha(output), bytes: output.length }
      : null,
  };
  if (output) await fs.writeFile(receipt.output.path, output, { flag: 'wx' });
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', {
    flag: 'wx',
  });
  return receipt;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    need(
      process.argv[i]?.startsWith('--') && process.argv[i + 1] && !options[process.argv[i]],
      'CLI_ARGUMENTS',
    );
    options[process.argv[i]] = process.argv[i + 1];
  }
  const keys = [
    '--input',
    '--output',
    '--fit-tool',
    '--equivalents',
    '--worker-module',
    '--runtime-receipt',
  ];
  need(
    Object.keys(options).length === keys.length && keys.every((key) => options[key]),
    'CLI_ARGUMENTS',
  );
  const receipt = await run(...keys.map((key) => options[key]));
  console.log(
    JSON.stringify({
      source_id: receipt.source_id,
      status: receipt.status,
      reason: receipt.reason ?? null,
    }),
  );
}
