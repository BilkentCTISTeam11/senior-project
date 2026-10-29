/**
 * Generates small, procedural GLB models (plus placeholder photos) for the seed catalog's SPOT /
 * LED_STRIP fixtures (task 11). Pure geometry and generated SVG — no external assets — so it is
 * idempotent and licence-free (CC0). Run: `pnpm --filter @keyif/api generate:fixture-models`
 * (writes into `seed/assets/models/` and `seed/assets/images/`).
 *
 * Each model's own origin sits at the bottom-centre of its bounding box (x/z centred, y = 0 at the
 * bottom), matching the convention `Model()` in the editor's `PlacedItemMesh.tsx` already assumes
 * for every other seeded fixture. The light-emitting part of each model is a mesh literally named
 * "Glow" with an emissive material — the editor toggles that mesh's `emissiveIntensity` to 0 when
 * the fixture is switched off (see `PlacedItemMesh.tsx`'s `Model()`), so any future generated
 * fixture can opt into the same on/off sync just by naming its glow mesh "Glow".
 */
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import path from 'node:path';

interface Geometry {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array;
}

function box(width: number, height: number, depth: number): Geometry {
  const w = width / 2;
  const d = depth / 2;
  const h = height;
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [0, 0, 1], v: [[-w, 0, d], [w, 0, d], [w, h, d], [-w, h, d]] },
    { n: [0, 0, -1], v: [[w, 0, -d], [-w, 0, -d], [-w, h, -d], [w, h, -d]] },
    { n: [1, 0, 0], v: [[w, 0, d], [w, 0, -d], [w, h, -d], [w, h, d]] },
    { n: [-1, 0, 0], v: [[-w, 0, -d], [-w, 0, d], [-w, h, d], [-w, h, -d]] },
    { n: [0, 1, 0], v: [[-w, h, d], [w, h, d], [w, h, -d], [-w, h, -d]] },
    { n: [0, -1, 0], v: [[-w, 0, -d], [w, 0, -d], [w, 0, d], [-w, 0, d]] },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const face of faces) {
    const base = positions.length / 3;
    for (const v of face.v) {
      positions.push(...v);
      normals.push(...face.n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint16Array(indices) };
}

/** Origin at bottom-centre; extends from y=0 to y=height. Open bottom (no cap) by default so a
 * separate "Glow" disk placed at y≈0 is visible through it, like a recessed spot housing. */
function cylinder(radius: number, height: number, segments = 20, capBottom = false): Geometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const nx = Math.cos(theta);
    const nz = Math.sin(theta);
    positions.push(nx * radius, 0, nz * radius);
    normals.push(nx, 0, nz);
    positions.push(nx * radius, height, nz * radius);
    normals.push(nx, 0, nz);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = i * 2 + 2;
    const d = i * 2 + 3;
    indices.push(a, b, c, b, d, c);
  }
  const topBase = positions.length / 3;
  positions.push(0, height, 0);
  normals.push(0, 1, 0);
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    positions.push(Math.cos(theta) * radius, height, Math.sin(theta) * radius);
    normals.push(0, 1, 0);
  }
  for (let i = 0; i < segments; i++) indices.push(topBase, topBase + 1 + i, topBase + 2 + i);
  if (capBottom) {
    const bottomBase = positions.length / 3;
    positions.push(0, 0, 0);
    normals.push(0, -1, 0);
    for (let i = 0; i <= segments; i++) {
      const theta = (i / segments) * Math.PI * 2;
      positions.push(Math.cos(theta) * radius, 0, Math.sin(theta) * radius);
      normals.push(0, -1, 0);
    }
    for (let i = 0; i < segments; i++) indices.push(bottomBase, bottomBase + 2 + i, bottomBase + 1 + i);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint16Array(indices) };
}

/** A flat, downward-facing disk (normal -Y) at height `y`. */
function diskDown(radius: number, y: number, segments = 20): Geometry {
  const positions: number[] = [0, y, 0];
  const normals: number[] = [0, -1, 0];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    positions.push(Math.cos(theta) * radius, y, Math.sin(theta) * radius);
    normals.push(0, -1, 0);
  }
  const indices: number[] = [];
  for (let i = 0; i < segments; i++) indices.push(0, i + 1, i + 2);
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint16Array(indices) };
}

function addMesh(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  name: string,
  geometry: Geometry,
  materialName: string,
  baseColor: [number, number, number, number],
  emissive?: [number, number, number],
) {
  const position = doc
    .createAccessor(`${name}-position`, buffer)
    .setType('VEC3')
    .setArray(geometry.positions);
  const normal = doc
    .createAccessor(`${name}-normal`, buffer)
    .setType('VEC3')
    .setArray(geometry.normals);
  const indices = doc
    .createAccessor(`${name}-indices`, buffer)
    .setType('SCALAR')
    .setArray(geometry.indices);
  const material = doc
    .createMaterial(materialName)
    .setBaseColorFactor(baseColor)
    .setRoughnessFactor(emissive ? 1 : 0.55)
    .setMetallicFactor(emissive ? 0 : 0.15)
    .setDoubleSided(true);
  if (emissive) material.setEmissiveFactor(emissive);
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setAttribute('NORMAL', normal)
    .setIndices(indices)
    .setMaterial(material);
  return doc.createMesh(name).addPrimitive(primitive);
}

/** A small ceiling/track spot: a cylindrical housing + a "Glow" disk facing down through its open mouth. */
function buildSpot(diameter: number, height: number): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const bodyRadius = diameter / 2;
  const body = addMesh(doc, buffer, 'Housing', cylinder(bodyRadius, height, 20), 'Housing', [0.16, 0.16, 0.18, 1]);
  const glow = addMesh(
    doc,
    buffer,
    'Glow',
    diskDown(bodyRadius * 0.8, 0.002),
    'Glow',
    [1, 0.96, 0.85, 1],
    [1, 0.92, 0.72],
  );
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(body));
  scene.addChild(doc.createNode('Glow').setMesh(glow));
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A thin LED strip: a slim housing box + a slightly narrower "Glow" strip along its underside. */
function buildLedStrip(length: number, width: number, height: number): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const body = addMesh(doc, buffer, 'Housing', box(length, height, width), 'Housing', [0.82, 0.82, 0.8, 1]);
  const glowGeometry = box(length * 0.96, 0.002, width * 0.6);
  // Nudge the thin glow slab a hair above y=0 (the housing's own underside) so the two coplanar
  // bottom faces don't z-fight; the model's own origin still sits exactly at y=0.
  for (let i = 1; i < glowGeometry.positions.length; i += 3) glowGeometry.positions[i]! += 0.001;
  const glow = addMesh(doc, buffer, 'Glow', glowGeometry, 'Glow', [1, 0.96, 0.85, 1], [1, 0.9, 0.68]);
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(body));
  scene.addChild(doc.createNode('Glow').setMesh(glow));
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

const outDir = path.resolve(__dirname, '../../../../seed/assets/models');
const imagesOutDir = path.resolve(__dirname, '../../../../seed/assets/images');

const models: { file: string; build: () => Document }[] = [
  { file: 'spot-recessed.glb', build: () => buildSpot(0.09, 0.06) },
  { file: 'spot-track.glb', build: () => buildSpot(0.1, 0.12) },
  { file: 'led-strip-ceiling.glb', build: () => buildLedStrip(1.5, 0.02, 0.02) },
  { file: 'led-strip-wall.glb', build: () => buildLedStrip(1.0, 0.02, 0.02) },
];

/** A plain placeholder photo — a soft warm glow on a dark ground — for products whose real vendor
 * photography doesn't exist yet (seed data only; matches the 1200×900 size of the other seed images). */
async function placeholderPhoto(file: string, glowX: number): Promise<void> {
  const svg = `<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="glow" cx="${glowX}" cy="0.42" r="0.55">
        <stop offset="0%" stop-color="#fff3d6" />
        <stop offset="45%" stop-color="#e8c98a" />
        <stop offset="100%" stop-color="#2a2620" />
      </radialGradient>
    </defs>
    <rect width="1200" height="900" fill="#1c1a17" />
    <rect width="1200" height="900" fill="url(#glow)" />
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toFile(path.join(imagesOutDir, file));
}

const images: { file: string; glowX: number }[] = [
  { file: 'gomme-led-spot-1.jpg', glowX: 0.5 },
  { file: 'ray-spot-armaturu-1.jpg', glowX: 0.5 },
  { file: 'tavan-kovu-led-serit-1.jpg', glowX: 0.3 },
  { file: 'tv-arkasi-led-serit-1.jpg', glowX: 0.7 },
];

async function main() {
  const io = new NodeIO();
  for (const model of models) {
    const doc = model.build();
    const outPath = path.join(outDir, model.file);
    await io.write(outPath, doc);
    console.log(`wrote ${outPath}`);
  }
  for (const image of images) {
    await placeholderPhoto(image.file, image.glowX);
    console.log(`wrote ${path.join(imagesOutDir, image.file)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
