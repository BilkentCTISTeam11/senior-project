import { Buffer } from 'node:buffer';
import os from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath, URL } from 'node:url';
import {
  computeFeatures,
  extractTriangles,
  dhash,
  hamming,
  processRow,
  run,
  hash,
  PIN,
} from './front-features.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const workerModule = path.join(root, 'apps/worker/dist/glb.js');
const w = await import(pathToFileURL(workerModule));
const require = createRequire(path.join(root, 'apps/worker/package.json'));
const { Document, NodeIO } = require('@gltf-transform/core');
const sharp = require('sharp');

/** A triangular prism whose mass sits towards +z when `skew` > 0 (positions in metres). */
function prism(skew) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const z1 = 0.5 + skew;
  const positions = new Float32Array([
    -0.5,
    0,
    -0.5,
    0.5,
    0,
    -0.5,
    0,
    0,
    z1,
    -0.5,
    1,
    -0.5,
    0.5,
    1,
    -0.5,
    0,
    1,
    z1,
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 3, 4, 5, 0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5,
  ]);
  const primitive = doc
    .createPrimitive()
    .setAttribute(
      'POSITION',
      doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer),
    )
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
  const mesh = doc.createMesh('prism').addPrimitive(primitive);
  const node = doc.createNode('n').setMesh(mesh);
  doc.createScene('s').addChild(node);
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]);
  return { doc, node };
}
const features = (doc) => computeFeatures(extractTriangles(doc));

test('a symmetric box has no depth offset and its profile sums to one', async () => {
  const doc = await w.readGlb(await w.buildParametricBox({ width: 1, depth: 0.5, height: 0.8 }));
  const f = features(doc);
  assert.equal(f.triangles, 12);
  assert.ok(Math.abs(f.c) < 1e-6 && Math.abs(f.c_top) < 1e-6 && Math.abs(f.c_bottom) < 1e-6);
  assert.ok(Math.abs(f.profile_z.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.equal(f.profile_z.length, 8);
});

test('an asymmetric prism has a signed offset; turning it around Y flips the sign exactly', () => {
  const { doc, node } = prism(0.4);
  const f = features(doc);
  assert.ok(Math.abs(f.c) > 0.05, `c=${f.c}`);
  // 180 degrees about Y (quaternion [0,1,0,0]) mirrors z; the bounding box centre mirrors with it.
  node.setRotation([0, 1, 0, 0]);
  const flipped = features(doc);
  assert.ok(Math.abs(flipped.c + f.c) < 1e-6, `${flipped.c} vs ${f.c}`);
  assert.equal(flipped.triangles, f.triangles);
  // The feature row is deterministic.
  assert.deepEqual(features(prism(0.4).doc), f);
});

test('translation does not change the features (A-04 only translates)', () => {
  const { doc, node } = prism(0.4);
  const base = features(doc);
  node.setTranslation([3, -2, 7]);
  assert.deepEqual(features(doc), base);
});

test('degenerate and empty input fail closed', () => {
  assert.throws(() => computeFeatures(new Float64Array(0)), /NO_TRIANGLES/);
  assert.throws(() => computeFeatures(new Float64Array(9)), /DEGENERATE_GEOMETRY/);
  assert.throws(() => computeFeatures([0, 0, 0, 1, 0, 0, 0, 1, NaN]), /NONFINITE_POSITION/);
});

test('dhash and hamming', () => {
  const gradient = Uint8Array.from({ length: 72 }, (_, i) => 255 - (i % 9) * 20);
  assert.equal(dhash(gradient), 'ffffffffffffffff');
  const rising = Uint8Array.from({ length: 72 }, (_, i) => (i % 9) * 20);
  assert.equal(dhash(rising), '0000000000000000');
  assert.equal(hamming('ffffffffffffffff', '0000000000000000'), 64);
  assert.equal(hamming('0000000000000001', '0000000000000003'), 1);
  assert.throws(() => dhash(new Uint8Array(3)), /DHASH_INPUT/);
});

async function fixtureDir() {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'cv2-05f-ff-'));
  const { doc } = prism(0.3);
  const glb = Buffer.from(await new NodeIO().writeBinary(doc));
  await fs.writeFile(path.join(dir, 'a.glb'), glb);
  const imageA = await sharp({
    create: { width: 64, height: 64, channels: 3, background: '#808080' },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 32, height: 64, channels: 3, background: '#ffffff' },
        })
          .png()
          .toBuffer(),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
  const imageB = await sharp(imageA).negate().png().toBuffer();
  await fs.writeFile(path.join(dir, 'i1.png'), imageA);
  await fs.writeFile(path.join(dir, 'i2.png'), imageB);
  return { dir, glb, imageA, imageB };
}

test('processRow writes geometry and distinct image hashes; a hash mismatch is refused', async () => {
  const { dir, glb, imageA, imageB } = await fixtureDir();
  try {
    const row = {
      schema_version: 1,
      source_id: 'abo-B0000000A1',
      source_path: path.join(dir, 'a.glb'),
      input_sha256: hash(glb),
      images: [
        { path: path.join(dir, 'i1.png'), sha256: hash(imageA) },
        { path: path.join(dir, 'i2.png'), sha256: hash(imageB) },
      ],
    };
    const { geometry, hashes } = await processRow(w, row, sharp);
    assert.equal(geometry.schema, 'keyif.cv2-05f-front-features/1');
    assert.ok(Math.abs(geometry.c) > 0.05);
    assert.equal(hashes.images.length, 2);
    assert.ok(
      hamming(hashes.images[0].dhash, hashes.images[1].dhash) > 20,
      'a negated image differs',
    );
    await assert.rejects(
      processRow(w, { ...row, input_sha256: '0'.repeat(64) }, sharp),
      /INPUT_HASH_OR_SIZE_MISMATCH/,
    );
    await assert.rejects(processRow(w, { ...row, source_id: '../x' }, sharp), /INPUT_CONTRACT/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('run() checks the runtime pin, writes an exclusive directory and records failures', async () => {
  const { dir, glb } = await fixtureDir();
  try {
    const workerBytes = await fs.readFile(workerModule);
    const pin = {
      imageId: PIN.imageId,
      workerModule: PIN.workerModule,
      workerSha256: hash(workerBytes),
      exports: Object.keys(w).sort(),
    };
    const receipt = path.join(dir, 'runtime.json');
    await fs.writeFile(receipt, JSON.stringify(pin));
    const rows = [
      {
        schema_version: 1,
        source_id: 'abo-ok',
        source_path: path.join(dir, 'a.glb'),
        input_sha256: hash(glb),
        images: [],
      },
      {
        schema_version: 1,
        source_id: 'abo-bad',
        source_path: path.join(dir, 'a.glb'),
        input_sha256: '1'.repeat(64),
        images: [],
      },
    ];
    const input = path.join(dir, 'rows.jsonl');
    await fs.writeFile(input, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    // A receipt that does not match the pinned worker image is refused.
    const wrong = path.join(dir, 'wrong.json');
    await fs.writeFile(wrong, JSON.stringify({ ...pin, workerSha256: '2'.repeat(64) }));
    await assert.rejects(
      run(input, path.join(dir, 'out0'), workerModule, wrong),
      /RUNTIME_PIN_MISMATCH/,
    );
    await assert.rejects(
      run(input, path.join(dir, 'out0'), workerModule, wrong, {
        pin: { ...PIN, workerSha256: pin.workerSha256, exports: pin.exports },
      }),
      /RUNTIME_PIN_MISMATCH/,
    );
    // The local apps/worker/dist/glb.js is rebuilt from the current tree (the pinned production image is an older build,
    // see INTEG-NEXT-validation.md), so the test pins the build it just hashed instead of the image constant.
    const localPin = { pin: { ...PIN, workerSha256: pin.workerSha256, exports: pin.exports } };
    const results = await run(input, path.join(dir, 'out'), workerModule, receipt, localPin);
    assert.deepEqual(
      results.map((r) => [r.source_id, r.status]),
      [
        ['abo-bad', 'decode_failure'],
        ['abo-ok', 'features_ready'],
      ],
    );
    const written = (await fs.readdir(path.join(dir, 'out'))).sort();
    assert.deepEqual(written, [
      'abo-ok.front-features.json',
      'abo-ok.image-hashes.json',
      'results.jsonl',
    ]);
    const bytes = await fs.readFile(path.join(dir, 'out/abo-ok.front-features.json'));
    assert.equal(results[1].features_sha256, hash(bytes));
    assert.equal(bytes.at(-1), 10);
    await assert.rejects(run(input, path.join(dir, 'out'), workerModule, receipt, localPin), /EEXIST/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
