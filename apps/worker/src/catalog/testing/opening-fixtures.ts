/**
 * CV2-16d1 test support: synthetic GLBs (one mesh `Cube`, one primitive per named material, like the regenerated opening
 * models) and a complete loader scenario for the eight reviewed rows. No real model is read or committed.
 */
import { readFileSync } from 'node:fs';
import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import {
  CategoryRolesSchema,
  OPENING_FIXTURE_SET,
  sha256,
  type CategoryRoles,
} from '@keyif/catalog-manifest';
import {
  OPENING_DELTA_PINS,
  openingReceiptSha256,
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
}

/** A GLB with one mesh (materials get distinct colours so the mobile derivative's dedup keeps them apart, like real materials) and one box primitive per part, each with its own named PBR material. */
export async function buildOpeningGlb(parts: GlbPart[], meshName = 'Cube'): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const mesh = doc.createMesh(meshName);
  const materials = new Map<string, ReturnType<Document['createMaterial']>>();
  for (const part of parts) {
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
  doc.createScene('scene').addChild(doc.createNode('Cube').setMesh(mesh));
  return writeGlb(doc);
}

/** Parts of a model that passes the gate: bottom-centre on the sill, z = 0 at the wall centre. */
export function openingParts(
  name: string,
  options: { glass?: boolean; sillReach?: number; zShift?: number } = {},
): GlbPart[] {
  const expected = OPENING_FIXTURE_SET[name]!;
  const glass = options.glass ?? expected.glazed;
  const dz = options.zShift ?? 0;
  const isWindow = expected.category === 'pencere';
  // Outer = nominal + 0.08 (doors, windows) except the balcony, whose outer equals its nominal.
  const balcony = name.includes('balcony');
  const w = expected.nominal.width + (balcony ? 0 : 0.08);
  const h = expected.nominal.height + (balcony ? 0 : isWindow ? 0 : 0.07);
  const parts: GlbPart[] = [
    {
      material: isWindow || balcony ? 'Frame' : 'Leaf',
      min: [-w / 2, 0, -0.05 + dz],
      max: [w / 2, h, 0.05 + dz],
    },
  ];
  if (glass)
    parts.push({
      material: 'Glass',
      min: [-w / 4, h * 0.4, -0.01 + dz],
      max: [w / 4, h * 0.8, 0.01 + dz],
    });
  if (isWindow && !balcony)
    parts.push({
      material: 'Marble',
      min: [-w / 2, h - 0.02, 0.05 + dz],
      max: [w / 2, h, options.sillReach ?? 0.16],
    });
  return parts;
}

export const TEST_HANDOFF: HandoffAttestations = {
  sha256: sha256('synthetic-handoff'),
  abo: 'ABO GLBs: front +Z',
  renoda: 'Fixtures and SAM 3D: front +Z, CC0',
};

const data = (name: string) =>
  readFileSync(new URL(`../../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
export const openingsFileBytes = () => data('selection-r2-sources/fixture-sources-openings.json');
export const testRoles = (): CategoryRoles =>
  CategoryRolesSchema.parse(JSON.parse(data('category-roles.json').toString('utf8')));
export const testLeaves = (): string[] =>
  JSON.parse(data('canonical-leaves.json').toString('utf8')) as string[];

export async function pngImage(shade: number): Promise<Buffer> {
  return sharp({
    create: { width: 900, height: 900, channels: 3, background: { r: shade, g: 120, b: 80 } },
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
        scriptSha256: sha256('fix_openings.py'),
        paramsSha256: sha256('params-16d1.json'),
        image: 'renoda/blender:4.2.3',
        imageDigest: `sha256:${sha256('image')}`,
        blender: '4.2.3',
        transform: 'z-shift -0.05; trim sill',
      };
      return { ...body, receiptSha256: openingReceiptSha256(body) };
    });
  return Buffer.from(JSON.stringify({ schemaVersion: 1, receipts }));
}

/** A full, admissible loader input for the eight reviewed rows; `tweak` may replace any model's parts. */
export async function openingScenario(
  tweak: Partial<Record<string, GlbPart[]>> = {},
): Promise<OpeningLoaderInput> {
  const glbs = new Map<string, Buffer>();
  const images = new Map<string, { studio: Buffer; room: Buffer }>();
  let shade = 0;
  for (const name of Object.keys(OPENING_FIXTURE_SET)) {
    glbs.set(name, await buildOpeningGlb(tweak[name] ?? openingParts(name)));
    images.set(name, {
      studio: await pngImage(shade++ * 7 + 10),
      room: await pngImage(shade++ * 7 + 11),
    });
  }
  return {
    openingsBytes: openingsFileBytes(),
    glbs,
    images,
    receiptsBytes: receiptsBytes(glbs),
    handoff: TEST_HANDOFF,
    roles: testRoles(),
    leaves: testLeaves(),
    revision: 'cv2-16d1-test',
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
): OpeningDeltaPins {
  return {
    ...OPENING_DELTA_PINS,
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
export async function verifiedOpeningScenario(tweak: Partial<Record<string, GlbPart[]>> = {}) {
  const input = await openingScenario(tweak);
  const out = await convertOpeningFixtures(input);
  const bytes = deltaBytes(out, input);
  const frozen = verifyOpeningDelta(bytes, deltaPins(bytes, null), undefined, { freeze: true });
  const pins = deltaPins(bytes, frozen.hashes.uploadPlan);
  return { input, out, bytes, pins, delta: verifyOpeningDelta(bytes, pins) };
}
