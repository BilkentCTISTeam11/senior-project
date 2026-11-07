/**
 * CV2-16c1 test fixtures: small spot GLBs (an open-bottom housing cylinder and a down-facing `Glow` disc, like the dev-seed `buildSpot`), 1024²
 * WebP renders and a generator output directory with receipts that name the repository's own params/script shas. They stand in for the
 * ai-server `gen_light.py` run in the unit tests and the scratch runner; they are never frozen into the repository.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import { OBJECT_SIZE_TABLE, OBJECT_SIZE_TABLE_REC } from '@keyif/catalog-manifest/object-import';
import { writeGlb } from '../../glb.js';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export interface SpotShape {
  diameter: number;
  height: number;
  glowDiameter: number;
  glowY: number;
  /** Shift of the whole model on X (an origin fault). */
  offsetX?: number;
  /** Without the `Glow` mesh (a Glow fault). */
  noGlow?: boolean;
  segments?: number;
}

function addMesh(
  doc: Document,
  name: string,
  positions: number[],
  normals: number[],
  indices: number[],
  material: ReturnType<Document['createMaterial']>,
) {
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const prim = doc
    .createPrimitive()
    .setAttribute(
      'POSITION',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer),
    )
    .setAttribute(
      'NORMAL',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer),
    )
    .setIndices(
      doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer),
    )
    .setMaterial(material);
  return doc.createMesh(name).addPrimitive(prim);
}

/** A spot GLB: housing from y = 0 to `height` (closed top), `Glow` disc at `glowY` facing −Y; origin bottom-centre unless `offsetX`. */
export async function spotGlb(shape: SpotShape): Promise<Buffer> {
  const doc = new Document();
  doc.createBuffer();
  const seg = shape.segments ?? 24;
  const r = shape.diameter / 2;
  const dx = shape.offsetX ?? 0;
  const housing = doc
    .createMaterial('Housing')
    .setBaseColorFactor([0.92, 0.92, 0.92, 1])
    .setRoughnessFactor(0.5)
    .setMetallicFactor(0);
  const p: number[] = [];
  const n: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    p.push(dx + c * r, 0, s * r, dx + c * r, shape.height, s * r);
    n.push(c, 0, s, c, 0, s);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const top = p.length / 3;
  p.push(dx, shape.height, 0);
  n.push(0, 1, 0);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    p.push(dx + Math.cos(a) * r, shape.height, Math.sin(a) * r);
    n.push(0, 1, 0);
  }
  for (let i = 0; i < seg; i++) idx.push(top, top + 2 + i, top + 1 + i);
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(addMesh(doc, 'Housing', p, n, idx, housing)));
  if (!shape.noGlow) {
    const glow = doc
      .createMaterial('Glow')
      .setBaseColorFactor([1, 0.93, 0.82, 1])
      .setEmissiveFactor([1, 0.93, 0.82]);
    const gp = [dx, shape.glowY, 0];
    const gn = [0, -1, 0];
    const gi: number[] = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      gp.push(
        dx + (Math.cos(a) * shape.glowDiameter) / 2,
        shape.glowY,
        (Math.sin(a) * shape.glowDiameter) / 2,
      );
      gn.push(0, -1, 0);
      gi.push(0, 1 + i, 1 + ((i + 1) % seg));
    }
    scene.addChild(doc.createNode('Glow').setMesh(addMesh(doc, 'Glow', gp, gn, gi, glow)));
  }
  doc.getRoot().setDefaultScene(scene);
  return writeGlb(doc);
}

/** CV2-04g: a closed-can recessed downlight (metres, Y up, origin bottom-centre, ring face at y = 0). */
export interface RecessedShape {
  ringDiameter: number;
  height: number;
  flange: number;
  openingDiameter: number;
  canDiameter: number;
  glowDiameter: number;
  /** Lens height above the ceiling plane (y = flange). */
  glowAbove: number;
  /** Without the top cap (an open can: `cavity_open`). */
  noCap?: boolean;
  /** A cap but no flange top / can wall under it (`cavity_open`: the silhouette is not the can). */
  noWall?: boolean;
  /** Height of the flange step instead of `flange` (a wrong flange step). */
  stepY?: number;
  segments?: number;
}

/**
 * A recessed GLB like `gen_light.py spot_recessed` builds: `Housing` = ring underside, ring side, flange top, can wall and (unless `noCap`) the
 * top cap fan; `Glow` = a down-facing lens disc above the plane line. No reflector (the verify rules do not read it).
 */
export async function recessedGlb(shape: RecessedShape): Promise<Buffer> {
  const doc = new Document();
  doc.createBuffer();
  const seg = shape.segments ?? 24;
  const ringR = shape.ringDiameter / 2;
  const canR = shape.canDiameter / 2;
  const openR = shape.openingDiameter / 2;
  const housing = doc
    .createMaterial('Housing')
    .setBaseColorFactor([0.92, 0.92, 0.92, 1])
    .setRoughnessFactor(0.5)
    .setMetallicFactor(0);
  const p: number[] = [];
  const n: number[] = [];
  const idx: number[] = [];
  // Profile rings bottom to top: (radius, y) with the surface between consecutive rings (the top ring is closed by a fan below).
  const profile: [number, number][] = [
    [openR, 0],
    [ringR, 0],
    [ringR, shape.stepY ?? shape.flange],
    [canR, shape.stepY ?? shape.flange],
    [canR, shape.height],
  ];
  profile.forEach(([r, y]) => {
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      p.push(Math.cos(a) * r, y, Math.sin(a) * r);
      n.push(0, 1, 0);
    }
  });
  for (let k = 0; k + 1 < profile.length; k++)
    for (let i = 0; i < seg && !(shape.noWall && k >= 2); i++) {
      const a = k * seg + i;
      const b = k * seg + ((i + 1) % seg);
      idx.push(a, b, a + seg, b, b + seg, a + seg);
    }
  if (!shape.noCap) {
    const centre = p.length / 3;
    p.push(0, shape.height, 0);
    n.push(0, 1, 0);
    const topRing = (profile.length - 1) * seg;
    for (let i = 0; i < seg; i++) idx.push(centre, topRing + ((i + 1) % seg), topRing + i);
  }
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(addMesh(doc, 'Housing', p, n, idx, housing)));
  const glow = doc
    .createMaterial('Glow')
    .setBaseColorFactor([1, 0.93, 0.82, 1])
    .setEmissiveFactor([1, 0.93, 0.82]);
  const glowY = shape.flange + shape.glowAbove;
  const gp = [0, glowY, 0];
  const gn = [0, -1, 0];
  const gi: number[] = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    gp.push((Math.cos(a) * shape.glowDiameter) / 2, glowY, (Math.sin(a) * shape.glowDiameter) / 2);
    gn.push(0, -1, 0);
    gi.push(0, 1 + i, 1 + ((i + 1) % seg));
  }
  scene.addChild(doc.createNode('Glow').setMesh(addMesh(doc, 'Glow', gp, gn, gi, glow)));
  doc.getRoot().setDefaultScene(scene);
  return writeGlb(doc);
}

/** A deterministic 1024² WebP of one flat colour with a darker disc (stands in for a render). */
export async function renderWebp(rgb: [number, number, number]): Promise<Buffer> {
  const disc = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><circle cx="512" cy="512" r="200" fill="#ddd"/></svg>`,
  );
  return sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 3,
      background: { r: rgb[0], g: rgb[1], b: rgb[2] },
    },
  })
    .composite([{ input: disc }])
    .webp({ quality: 80 })
    .toBuffer();
}

/** The image digest the fixture receipts name (passed to `freezeObject` as `expectedImageDigest` in tests). */
export const FIXTURE_IMAGE_DIGEST = `sha256:${'d'.repeat(64)}`;
export interface GenAsset {
  assetId: string;
  shape: SpotShape;
  /** CV2-04g: a recessed asset (its GLB is `recessedGlb`, `shape` is ignored). */
  recessed?: RecessedShape;
}
/** The nine 16c1 sizes with the dimensions of `params-16c1.json` (= `OBJECT_SIZE_TABLE`). */
export const FIXTURE_SPOTS: GenAsset[] = OBJECT_SIZE_TABLE.map((row) => ({
  assetId: row.assetId,
  shape: {
    diameter: row.diameterMm / 1000,
    height: row.heightMm / 1000,
    glowDiameter: row.glowMm / 1000,
    glowY: row.profile === 'slim' ? 0.0005 : 0.01,
  },
}));
/** The three recessed sizes with the dimensions of `params-04g.json` (= `OBJECT_SIZE_TABLE_REC`; opening = cut − 4 mm, can = ring − 6 mm). */
export const FIXTURE_REC_SPOTS: GenAsset[] = OBJECT_SIZE_TABLE_REC.map((row) => ({
  assetId: row.assetId,
  shape: {
    diameter: row.diameterMm / 1000,
    height: row.heightMm / 1000,
    glowDiameter: row.glowMm / 1000,
    glowY: 0.01,
  },
  recessed: {
    ringDiameter: row.diameterMm / 1000,
    height: row.heightMm / 1000,
    flange: row.recess!.flangeMm / 1000,
    openingDiameter: (row.recess!.cutMm - 4) / 1000,
    canDiameter: (row.diameterMm - 6) / 1000,
    glowDiameter: row.glowMm / 1000,
    glowAbove:
      (row.assetId === 'spot-rec-80' ? 8 : row.assetId === 'spot-rec-100' ? 10 : 12) / 1000,
  },
}));
/**
 * Writes `<gen>/<assetId>/{<assetId>.glb, studio.webp, lit.webp, receipt.json}` like the server run, with the params/script shas of `repoRoot`.
 * `receipt` overrides receipt fields (e.g. a local dry run's Blender version).
 */
export async function writeGenOutput(
  gen: string,
  repoRoot: string,
  assets: GenAsset[] = FIXTURE_SPOTS,
  receipt: Record<string, unknown> = {},
  /** CV2-04g: the params file of the wave (`params-04g.json` for the recessed fixtures). */
  paramsFile = 'params-16c1.json',
) {
  const paramsSha256 = sha(readFileSync(join(repoRoot, 'tools/catalog-cv216/blender', paramsFile)));
  const scriptSha256 = sha(
    readFileSync(join(repoRoot, 'tools/catalog-cv216/blender/gen_light.py')),
  );
  for (const [i, asset] of assets.entries()) {
    const dir = join(gen, asset.assetId);
    mkdirSync(dir, { recursive: true });
    const files: [string, Buffer][] = [
      [
        `${asset.assetId}.glb`,
        asset.recessed ? await recessedGlb(asset.recessed) : await spotGlb(asset.shape),
      ],
      ['studio.webp', await renderWebp([120 + i * 10, 122, 128])],
      ['lit.webp', await renderWebp([40, 38 + i * 10, 36])],
    ];
    for (const [name, data] of files) writeFileSync(join(dir, name), data);
    const body = {
      assetId: asset.assetId,
      paramsSha256,
      scriptSha256,
      blender: '4.2.3',
      imageDigest: FIXTURE_IMAGE_DIGEST,
      outputs: files.map(([path, data]) => ({ path, sha256: sha(data), bytes: data.length })),
      ...receipt,
    };
    writeFileSync(join(dir, 'receipt.json'), `${JSON.stringify(body, null, 2)}\n`);
  }
}

/**
 * `object-import.ts` source with the c1 pin line put back to the null placeholder: test repository copies start unfrozen even though the
 * committed source is pinned (the real set, frozen 2026-11-03).
 */
export const unpinnedObjectImportSource = (source: string, wave: 'c1' | 'rec' = 'c1') =>
  source.replace(
    new RegExp(`${wave}: \\{ setSha256: '[a-f0-9]{64}', verifyReportSha256: '[a-f0-9]{64}' \\},`),
    `${wave}: { setSha256: null, verifyReportSha256: null },`,
  );
