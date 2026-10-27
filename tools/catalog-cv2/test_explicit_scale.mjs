import { Buffer } from 'node:buffer';
import process from 'node:process';
import os from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath, URL } from 'node:url';
import {
  loadFit,
  transform,
  sourceBasis,
  run,
  FIT_SHA,
  EQUIVALENTS_SHA,
} from './fit-explicit-scale.mjs';
const root = fileURLToPath(new URL('../..', import.meta.url));
const aTools = process.env.KEYIF_A_TOOLS;
assert(aTools, 'Set KEYIF_A_TOOLS to the reviewed read-only A tools directory');
const fit = await loadFit(path.join(aTools, 'fit-nominal.mjs'));
const worker = await import(pathToFileURL(path.join(root, 'apps/worker/dist/glb.js')));
const eqBytes = await fs.readFile(
  path.join(root, 'docs/tasks/catalog/CV2-05a6-sam-equivalents.json'),
);
assert.equal(fit.sha256(eqBytes), EQUIVALENTS_SHA);
const items = JSON.parse(eqBytes).items;
const item = (id) => items.find((row) => row.id === id);
async function box(size) {
  const doc = await worker.readGlb(await worker.buildParametricBox(size));
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]);
  return worker.writeGlb(doc);
}
function input(eq) {
  return { scale: eq.scale, mount: 'floor' };
}
test('all thirteen approved uniform scales preserve raw content and measured mm identity', async () => {
  for (const eq of items) {
    const bytes = Buffer.from(await box(eq.modelDims));
    const result = await transform(bytes, input(eq), worker, fit, eq);
    assert.equal(result.status, 'staged', eq.id);
    assert.deepEqual(result.final.nodes.at(-1).scale, [eq.scale, eq.scale, eq.scale]);
    assert.equal(
      result.preservation.source_content_sha256,
      result.preservation.output_content_sha256,
    );
    assert(Object.values(result.delta_mm).every((n) => Math.abs(n) <= 2));
  }
});
test('TV with >10% equivalent residual is staged, never percentage-quarantined', async () => {
  const eq = item('tv-40-stand'),
    bytes = Buffer.from(await box(eq.modelDims));
  const result = await transform(bytes, input(eq), worker, fit, eq);
  assert(Math.max(...Object.values(result.residual).map(Math.abs)) > 0.1);
  assert.equal(result.status, 'staged');
});
test('preservation tamper, unsupported GLB and wrong approved scale fail closed', async () => {
  const eq = item('tv-40-stand'),
    bytes = Buffer.from(await box(eq.modelDims));
  await assert.rejects(
    transform(bytes, { ...input(eq), scale: 1 }, worker, fit, eq),
    /UNAPPROVED_SCALE/,
  );
  await assert.rejects(
    transform(Buffer.from('not a model'), input(eq), worker, fit, eq),
    /INVALID_GLB/,
  );
  const tampered = {
    ...worker,
    writeGlb: async (doc) => {
      doc.getRoot().listMaterials()[0].setMetallicFactor(0.987);
      return worker.writeGlb(doc);
    },
  };
  await assert.rejects(
    transform(bytes, input(eq), tampered, fit, eq),
    /CONTENT_PRESERVATION_FAILURE/,
  );
});
test('2mm identity is enforced independently from a larger percentage residual', async () => {
  const eq = item('tv-40-stand'),
    bytes = Buffer.from(await box(eq.modelDims));
  await assert.rejects(
    transform(bytes, input(eq), worker, fit, {
      ...eq,
      finalDims: { ...eq.finalDims, width: eq.finalDims.width + 0.004 },
    }),
    (error) => {
      assert.equal(error.message, 'FINAL_IDENTITY_MISMATCH');
      assert.equal(error.delta_mm.width, -4);
      assert.equal(error.measured_mm.width, Math.round(eq.finalDims.width * 1000));
      return true;
    },
  );
  await assert.rejects(
    transform(bytes, input(eq), worker, fit, { ...eq, modelDims: { ...eq.modelDims, width: 1 } }),
    /SOURCE_MODEL_DIMS_MISMATCH/,
  );
});
test('toaster chooses verified staged dimensions; other items cannot use a staged basis', () => {
  const eq = item('toaster-oven');
  const receipt = {
    status: 'staged',
    source: { dimensions: { width: 9, depth: 9, height: 9 } },
    source_path: '/source',
    input_sha256: '1'.repeat(64),
    final: { dimensions: eq.modelDims },
    output: { path: '/staged.glb', sha256: '2'.repeat(64) },
  };
  assert.equal(sourceBasis(receipt, eq).source_basis, 'a02_staged');
  assert.throws(() => sourceBasis(receipt, item('tv-40-stand')), /SOURCE_MODEL_DIMS_MISMATCH/);
  assert.equal(
    sourceBasis(
      { ...receipt, source: { dimensions: eq.modelDims }, final: { dimensions: { width: 9 } } },
      eq,
    ).source_basis,
    'a02_source',
  );
});
test('wall attachment side and non-centred source transforms survive uniform scaling', async () => {
  const eq = item('split-ac-indoor'),
    doc = await worker.readGlb(await box(eq.modelDims));
  doc
    .getRoot()
    .listNodes()[0]
    .setTranslation([2, 3, eq.modelDims.depth / 2]);
  const result = await transform(
    Buffer.from(await worker.writeGlb(doc)),
    { ...input(eq), mount: 'wall' },
    worker,
    fit,
    eq,
  );
  assert.equal(result.anchor.axis, 'Z');
  assert.equal(result.final_anchor.side, result.anchor.side);
  assert(result.final.bounds.min[0] > 1);
  assert.deepEqual(result.final.nodes[0].translation, result.source.nodes[0].translation);
});

test('exclusive stage receipt binds tool, A tool, equivalent, source and published bytes', async () => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'cv2-05a7-scale-'));
  try {
    for (const child of ['source', 'input', 'output']) await fs.mkdir(path.join(dir, child));
    const eq = item('tv-40-stand'),
      bytes = Buffer.from(await box(eq.modelDims));
    const source = path.join(dir, 'source/model.glb');
    await fs.writeFile(source, bytes);
    const a02 = {
      source_id: eq.id,
      tool_sha256: FIT_SHA,
      status: 'quarantined',
      source_path: source,
      input_sha256: fit.sha256(bytes),
      source: { dimensions: eq.modelDims },
      metadata: { mount: 'floor' },
      output: null,
    };
    const a02File = path.join(dir, 'source/receipt.json'),
      a02Bytes = Buffer.from(JSON.stringify(a02));
    await fs.writeFile(a02File, a02Bytes);
    const row = {
      source_id: eq.id,
      scale: eq.scale,
      source_basis: 'a02_source',
      source_path: source,
      input_sha256: fit.sha256(bytes),
      mount: 'floor',
      a02_receipt_path: a02File,
      a02_receipt_sha256: fit.sha256(a02Bytes),
    };
    const inputFile = path.join(dir, 'input/row.json');
    await fs.writeFile(inputFile, JSON.stringify(row));
    const module = path.join(root, 'apps/worker/dist/glb.js'),
      runtime = path.join(dir, 'input/runtime.json');
    await fs.writeFile(
      runtime,
      JSON.stringify({
        imageId: 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac',
        workerModule: '/app/worker/dist/glb.js',
        workerSha256: fit.sha256(await fs.readFile(module)),
        exports: Object.keys(worker),
      }),
    );
    const args = [
      inputFile,
      path.join(dir, 'output/result'),
      path.join(aTools, 'fit-nominal.mjs'),
      path.join(root, 'docs/tasks/catalog/CV2-05a6-sam-equivalents.json'),
      module,
      runtime,
    ];
    const receipt = await run(...args);
    assert.equal(receipt.status, 'staged');
    assert.equal(receipt.import_ready, false);
    assert.equal(receipt.terminal, true);
    assert.equal(
      receipt.tool_sha256,
      fit.sha256(await fs.readFile(new URL('./fit-explicit-scale.mjs', import.meta.url))),
    );
    assert.equal(receipt.fit_nominal_sha256, FIT_SHA);
    assert.equal(receipt.equivalents_sha256, EQUIVALENTS_SHA);
    assert.equal(receipt.output.sha256, fit.sha256(await fs.readFile(receipt.output.path)));
    await assert.rejects(run(...args), /EEXIST/);
    await fs.writeFile(source, 'changed');
    await assert.rejects(
      run(...[args[0], path.join(dir, 'output/new'), ...args.slice(2)]),
      /HASH_MISMATCH/,
    );
    await assert.rejects(fs.stat(path.join(dir, 'output/new')), /ENOENT/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
