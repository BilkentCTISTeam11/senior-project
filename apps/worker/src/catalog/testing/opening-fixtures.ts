/**
 * CV2-16d1 test support: synthetic GLBs (one mesh `Cube`, one primitive per named material, like the regenerated opening
 * models) and a complete loader scenario for the 15 reviewed G1a doors. No real model is read or committed.
 */
import { readFileSync } from 'node:fs';
import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import {
  CategoryRolesSchema,
  G1A_LEAF_DIMS,
  OPENING_FIXTURE_SET,
  g1aAssetParts,
  sha256,
  type TextileFixtureExpectation,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import {
  OPENING_SET_DEFAULTS_BYTES,
  OPENING_SET_PINS,
  OPENING_SETS,
  G1B_TYPE_FACTS,
  g1bAssetParts,
  g1bOuterSize,
  g2aAssetParts,
  g2aOuterSize,
  openingReceiptSha256,
  type OpeningSetName,
  verifyOpeningDelta,
  type OpeningDeltaBytes,
  type OpeningDeltaPins,
  type OpeningReceipt,
} from '@keyif/catalog-manifest/opening-delta';
import { writeGlb } from '../../glb.js';
import type { HandoffAttestations } from '../descriptor-provenance.js';
import {
  convertOpeningFixtures,
  type OpeningLoaderInput,
  type OpeningLoaderOutput,
} from '../opening-descriptors.js';

type Vec = [number, number, number];
export interface GlbPart {
  /** Material (and so primitive) name; the glass contract is decided on this. */
  material: string;
  min: Vec;
  max: Vec;
  /**
   * CV2-16g1b: the node (and mesh) the part belongs to. Parts without it go to the one node/mesh `meshName`; with it every named group becomes its own node
   * with its own mesh (identity transform), in first-seen order, and a material used by two groups is ONE glTF material (like the real `Body` / `Slide_*` GLB).
   */
  node?: string;
  /** The mesh name of that node's group when it differs from the node name (a node `Cube` holding a mesh `Slide_Leaf`). */
  mesh?: string;
}

/** A GLB with one mesh (materials get distinct colours so the mobile derivative's dedup keeps them apart, like real materials) and one box primitive per part, each with its own named PBR material. */
export async function buildOpeningGlb(
  parts: GlbPart[],
  meshName = 'Cube',
  options: { translations?: Readonly<Record<string, Vec>> } = {},
): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const meshes = new Map<string, ReturnType<Document['createMesh']>>();
  const materials = new Map<string, ReturnType<Document['createMaterial']>>();
  for (const part of parts) {
    const groupName = part.node ?? meshName;
    let mesh = meshes.get(groupName);
    if (!mesh) {
      mesh = doc.createMesh(part.mesh ?? groupName);
      meshes.set(groupName, mesh);
    }
    const [x0, y0, z0] = part.min;
    const [x1, y1, z1] = part.max;
    const corners: Vec[] = [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ];
    const quads = [
      [0, 1, 2, 3],
      [5, 4, 7, 6],
      [4, 0, 3, 7],
      [1, 5, 6, 2],
      [3, 2, 6, 7],
      [4, 5, 1, 0],
    ];
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    quads.forEach((q, face) => {
      for (const c of q) positions.push(...corners[c]!);
      const n: Vec = [
        [0, 0, -1],
        [0, 0, 1],
        [-1, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
      ][face] as Vec;
      for (let i = 0; i < 4; i++) normals.push(...n);
      indices.push(face * 4, face * 4 + 1, face * 4 + 2, face * 4, face * 4 + 2, face * 4 + 3);
    });
    let material = materials.get(part.material);
    if (!material) {
      material = doc
        .createMaterial(part.material)
        .setBaseColorFactor([0.2 + 0.1 * materials.size, 0.5, 0.8 - 0.1 * materials.size, 1])
        .setRoughnessFactor(0.6)
        .setMetallicFactor(0);
      materials.set(part.material, material);
    }
    mesh.addPrimitive(
      doc
        .createPrimitive()
        .setAttribute(
          'POSITION',
          doc
            .createAccessor()
            .setType('VEC3')
            .setArray(new Float32Array(positions))
            .setBuffer(buffer),
        )
        .setAttribute(
          'NORMAL',
          doc
            .createAccessor()
            .setType('VEC3')
            .setArray(new Float32Array(normals))
            .setBuffer(buffer),
        )
        .setIndices(
          doc
            .createAccessor()
            .setType('SCALAR')
            .setArray(new Uint16Array(indices))
            .setBuffer(buffer),
        )
        .setMaterial(material),
    );
  }
  const scene = doc.createScene('scene');
  for (const [name, mesh] of meshes) {
    const node = doc.createNode(name).setMesh(mesh);
    const t = options.translations?.[name];
    if (t) node.setTranslation(t);
    scene.addChild(node);
  }
  return writeGlb(doc);
}

/**
 * Parts of a G1a door that passes the gate: bottom-centre on the sill, z = 0 at the wall centre, the OUTER size of the leaf table
 * (`G1A_LEAF_DIMS`: kasa + pervaz), glass in the half-glazed looks only.
 */
export function openingParts(
  name: string,
  options: { glass?: boolean; zShift?: number } = {},
): GlbPart[] {
  const expected = OPENING_FIXTURE_SET[name]!;
  const { leaf } = g1aAssetParts(name)!;
  const outer = G1A_LEAF_DIMS[leaf].outer;
  const glass = options.glass ?? expected.glazed;
  const dz = options.zShift ?? 0;
  const w = outer.width;
  const h = outer.height;
  const parts: GlbPart[] = [
    {
      material: 'Leaf',
      min: [-w / 2, 0, -outer.depth / 2 + dz],
      max: [w / 2, h, outer.depth / 2 + dz],
    },
  ];
  if (glass)
    parts.push({
      material: 'GlassFrosted',
      min: [-w / 4, h * 0.5, -0.003 + dz],
      max: [w / 4, h * 0.8, 0.003 + dz],
    });
  return parts;
}

/**
 * CV2-16g3a: parts of a G3a curtain pair that passes the gate: bottom-centre (x centre, min y 0, z centre 0, the rod line), the hung width
 * of the id, a 2.55 m height (hem to heading top) and 0.12 m of fold depth; ONE fabric material (never a glass-like name).
 */
export function textileParts(name: string, options: { material?: string } = {}): GlbPart[] {
  const expected = OPENING_SETS.g3a.fixtureSet[name]! as TextileFixtureExpectation;
  return [
    {
      material: options.material ?? 'Fabric',
      min: [-expected.width / 2, 0, -0.06],
      max: [expected.width / 2, 2.55, 0.06],
    },
  ];
}

/**
 * CV2-16g2a: parts of a G2a PVC window or balcony door that passes the gate: bottom-centre (x centre, min y 0, z centre 0 = the wall centre), the
 * reviewed outer size (width = nominal, height = nominal + 0.02), the 70 mm frame at z in [-0.035, +0.035] and the denizlik reaching z = -0.08 and
 * +0.08. Two `Glass` panes (4 mm each) with a `Spacer` between them, like the real model; the mobile derivative merges the panes and drops the spacer.
 */
export function windowParts(
  name: string,
  options: { zShift?: number; spacer?: boolean; widthExtra?: number } = {},
): GlbPart[] {
  const { size } = g2aAssetParts(name)!;
  const outer = g2aOuterSize(size);
  const w = outer.width;
  const h = outer.height;
  const dz = options.zShift ?? 0;
  // `widthExtra` widens the frame and the denizlik slab (a 6 cm sideways overhang is 0.06): the model the section 8.1 record check refuses
  const fw = w + (options.widthExtra ?? 0);
  const parts: GlbPart[] = [
    // the frame ring is one slab here; the denizlik slab under it carries the outer height and the +-0.08 reach
    { material: 'Frame', min: [-fw / 2, 0.02, -0.035 + dz], max: [fw / 2, h, 0.035 + dz] },
    { material: 'Sill', min: [-fw / 2, 0, -0.08 + dz], max: [fw / 2, 0.02, 0.08 + dz] },
    {
      material: 'Handle',
      min: [w / 2 - 0.12, 0.6, 0.036 + dz],
      max: [w / 2 - 0.1, 0.7, 0.05 + dz],
    },
    {
      material: 'Glass',
      min: [-w / 2 + 0.06, 0.1, -0.012 + dz],
      max: [w / 2 - 0.06, h - 0.06, -0.008 + dz],
    },
    {
      material: 'Glass',
      min: [-w / 2 + 0.06, 0.1, 0.008 + dz],
      max: [w / 2 - 0.06, h - 0.06, 0.012 + dz],
    },
  ];
  if (options.spacer !== false)
    parts.push({
      material: 'Spacer',
      min: [-w / 2 + 0.06, 0.1, -0.008 + dz],
      max: [w / 2 - 0.06, h - 0.06, 0.008 + dz],
    });
  return parts;
}

/**
 * CV2-16g1b: parts of a G1b sliding door that passes the gate and the set's record check: the reviewed outer size and z layout of its type, split into the
 * static node `Body` and the moving node `Slide_Leaf` (barn, pocket) or `Slide_Panel` (sürme), like the real generator output (one primitive per material and
 * node; the sürme's `Glass` material sits in BOTH nodes, with a `Spacer` beside each pane). Barn: the leaf stands in front of the wall face (z 0.08-0.12),
 * the hanger tops reach the outer height 2.20, the pull and the floor-guide pin reach z 0.145. Pocket: leaf and pulls inside z +-0.021. Sürme: the frame
 * 120 mm deep, the moving panel's lift handle reaching z 0.075.
 */
export function slidingParts(
  name: string,
  options: { widthExtra?: number; zShift?: number; slideNode?: string; leafNarrow?: number } = {},
): GlbPart[] {
  const { type, look, size } = g1bAssetParts(name)!;
  const o = g1bOuterSize(type, size);
  const w = o.width + (options.widthExtra ?? 0);
  const h = o.height;
  const dz = options.zShift ?? 0;
  const [zMin, zMax] = G1B_TYPE_FACTS[type].zRange;
  const slide = options.slideNode ?? (type === 'surme' ? 'Slide_Panel' : 'Slide_Leaf');
  const P = (node: string, material: string, min: Vec, max: Vec): GlbPart => ({
    node,
    material,
    min: [min[0], min[1], min[2] + dz],
    max: [max[0], max[1], max[2] + dz],
  });
  if (type === 'barn') {
    const leafMat = look === 'citali' ? 'Oak' : look === 'camli' ? 'BlackMatt' : 'LakeWhite';
    const parts = [
      P('Body', 'BlackMatt', [-0.05, 0, zMin], [0.05, 0.07, zMax]),
      P(slide, leafMat, [-w / 2, 0.02, 0.08], [w / 2, 2.12, 0.12]),
      P(slide, 'BlackMatt', [w / 2 - 0.2, 1.8, 0.12], [w / 2 - 0.15, h, 0.128]),
      P(slide, 'BlackMatt', [-w / 2 + 0.15, 1.8, 0.12], [-w / 2 + 0.2, h, 0.128]),
      P(slide, 'BlackMatt', [w / 2 - 0.08, 0.85, 0.12], [w / 2 - 0.06, 1.2, zMax]),
    ];
    if (look === 'camli')
      parts.push(P(slide, 'GlassFrosted', [-w / 4, 0.8, 0.095], [w / 4, 1.6, 0.105]));
    return parts;
  }
  if (type === 'cep')
    return [
      P('Body', 'SatinChrome', [-w / 2, 0, zMin], [w / 2, 0.008, zMax]),
      P(slide, 'LakeWhite', [-w / 2 + (options.leafNarrow ?? 0), 0.011, -0.02], [w / 2, h, 0.02]),
      P(slide, 'SatinChrome', [w / 2 - 0.07, 0.94, 0.02], [w / 2 - 0.035, 1.06, zMax]),
      P(slide, 'SatinChrome', [w / 2 - 0.07, 0.94, zMin], [w / 2 - 0.035, 1.06, -0.02]),
    ];
  return [
    P('Body', 'Frame', [-w / 2, 0.02, -0.06], [w / 2, h, 0.06]),
    P('Body', 'Track', [-w / 2, 0, -0.06], [w / 2, 0.02, 0.06]),
    P('Body', 'Sash', [-w / 2 + 0.06, 0.1, -0.045], [0.03, h - 0.06, -0.005]),
    P('Body', 'Glass', [-w / 2 + 0.12, 0.16, -0.03], [0.0, h - 0.12, -0.02]),
    P('Body', 'Spacer', [-w / 2 + 0.12, 0.16, -0.02], [0.0, h - 0.12, -0.01]),
    P(slide, 'Sash', [0.06, 0.1, 0.005], [w / 2 - 0.06, h - 0.06, 0.045]),
    P(slide, 'Glass', [0.08, 0.16, 0.02], [w / 2 - 0.12, h - 0.12, 0.03]),
    P(slide, 'Spacer', [0.08, 0.16, 0.01], [w / 2 - 0.12, h - 0.12, 0.02]),
    P(slide, 'Handle', [0.09, 1.0, 0.045], [0.11, 1.1, zMax]),
  ];
}

export const TEST_HANDOFF: HandoffAttestations = {
  sha256: sha256('synthetic-handoff'),
  abo: 'ABO GLBs: front +Z',
  renoda: 'Fixtures and SAM 3D: front +Z, CC0',
};

const data = (name: string) =>
  readFileSync(new URL(`../../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
export const openingsFileBytes = (set: OpeningSetName = 'g1a') =>
  data(`selection-r2-sources/${OPENING_SETS[set].sourcesFile}`);
export const testRoles = (): CategoryRoles =>
  CategoryRolesSchema.parse(JSON.parse(data('category-roles.json').toString('utf8')));
export const testLeaves = (): string[] =>
  JSON.parse(data('canonical-leaves.json').toString('utf8')) as string[];

export async function pngImage(shade: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 900,
      height: 900,
      channels: 3,
      background: { r: shade % 256, g: 120 + Math.floor(shade / 256), b: 80 },
    },
  })
    .webp({ quality: 50 })
    .toBuffer();
}

export function receiptsBytes(glbs: ReadonlyMap<string, Buffer>): Buffer {
  const receipts = [...glbs.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, glb]): OpeningReceipt => {
      const body = {
        assetId: name,
        inputGlbSha256: sha256(`input:${name}`),
        outputGlbSha256: sha256(glb),
        scriptSha256: sha256('gen_opening.py'),
        paramsSha256: sha256('params-16g-g1a.json'),
        image: 'renoda/blender:4.2.3',
        imageDigest: `sha256:${sha256('image')}`,
        blender: '4.2.3',
        transform: 'generated by gen_opening.py (synthetic test receipt)',
      };
      return { ...body, receiptSha256: openingReceiptSha256(body) };
    });
  return Buffer.from(JSON.stringify({ schemaVersion: 1, receipts }));
}

/** A full, admissible loader input for the 15 reviewed rows; `tweak` may replace any model's parts. */
export async function openingScenario(
  tweak: Partial<Record<string, GlbPart[]>> = {},
  set: OpeningSetName = 'g1a',
  /** Whole GLBs that replace the synthetic ones (a real generator output). */
  glbOverrides: Readonly<Record<string, Buffer>> = {},
): Promise<OpeningLoaderInput> {
  const glbs = new Map<string, Buffer>();
  const images = new Map<string, { studio: Buffer; room: Buffer }>();
  let shade = 0;
  for (const name of OPENING_SETS[set].assetIds) {
    glbs.set(
      name,
      glbOverrides[name] ??
        (await buildOpeningGlb(
          tweak[name] ??
            (set === 'g3a'
              ? textileParts(name)
              : set === 'g2a'
                ? windowParts(name)
                : set === 'g1b'
                  ? slidingParts(name)
                  : openingParts(name)),
        )),
    );
    images.set(name, {
      studio: await pngImage(shade++ * 7 + 10),
      room: await pngImage(shade++ * 7 + 11),
    });
  }
  return {
    openingsBytes: openingsFileBytes(set),
    glbs,
    images,
    receiptsBytes: receiptsBytes(glbs),
    handoff: TEST_HANDOFF,
    roles: testRoles(),
    leaves: testLeaves(),
    revision: `cv2-16${set}-test`,
    set,
  };
}

/* ---------------------------------------------------------------- delta */

/** The byte inputs of `verifyOpeningDelta` from a loader output (what the CLI writes and the freeze commit pins). */
export function deltaBytes(out: OpeningLoaderOutput, input: OpeningLoaderInput): OpeningDeltaBytes {
  return {
    manifest: Buffer.from(out.files.manifest),
    selection: Buffer.from(out.files.selection),
    freezeReport: Buffer.from(out.files.freezeReport),
    openingsSources: Buffer.from(input.openingsBytes),
    fixReceipts: Buffer.from(input.receiptsBytes),
  };
}
/** Synthetic pins for those bytes (the real ones are TODO until the freeze commit). */
export function deltaPins(
  bytes: OpeningDeltaBytes,
  uploadPlanSha256: string | null,
  set: OpeningSetName = 'g1a',
): OpeningDeltaPins {
  return {
    ...OPENING_SET_PINS[set],
    defaultsSha256: sha256(OPENING_SET_DEFAULTS_BYTES[set]),
    openingsSourcesSha256: sha256(bytes.openingsSources),
    selectionSha256: sha256(bytes.selection),
    manifestSha256: sha256(bytes.manifest),
    freezeReportSha256: sha256(bytes.freezeReport),
    fixReceiptsSha256: sha256(bytes.fixReceipts),
    handoffSha256: TEST_HANDOFF.sha256,
    uploadPlanSha256,
  };
}
/** A complete, verified synthetic delta: loader -> bytes -> freeze-mode verify (prints the upload plan pin) -> pinned verify. */
export async function verifiedOpeningScenario(
  tweak: Partial<Record<string, GlbPart[]>> = {},
  set: OpeningSetName = 'g1a',
) {
  const input = await openingScenario(tweak, set);
  const out = await convertOpeningFixtures(input);
  const bytes = deltaBytes(out, input);
  const frozen = verifyOpeningDelta(bytes, deltaPins(bytes, null, set), undefined, {
    freeze: true,
    set,
  });
  const pins = deltaPins(bytes, frozen.hashes.uploadPlan, set);
  return { input, out, bytes, pins, delta: verifyOpeningDelta(bytes, pins, undefined, { set }) };
}
