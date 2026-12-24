/**
 * OC-30 step 1 (finish `f4`, spec S6–S7 and the architect review A3–A13): a library material on one GLB material slot.
 *
 *  - `prepareLibrary` (async, once per slot): the tinted colour map at its full edge (1024), the target and the report. The
 *    size ladder only resizes what this made (A13).
 *  - `applyLibrarySlot` (sync, per ladder rung): replaces the slot (A12) — its textures and extensions cleared, textures that no
 *    other property uses disposed — then writes the colour, normal and metallic-roughness maps on TEXCOORD_0, the row's
 *    factors and extensions (never required), and UVs by `boxProjectUvs` in each part's own frame (`part-frame.ts`). The
 *    pre-finish base colour, roughness and metallic are kept in `extras.f4Base`, so a re-apply starts from the same slot (A4).
 *
 * Pure apart from `sharp`; no storage. f1–f3 never reach this file.
 */
import { Document, Primitive, TextureInfo, type Material, type mat4, type Texture } from '@gltf-transform/core';
import { KHRMaterialsClearcoat, KHRMaterialsIOR, KHRMaterialsSheen, KHRMaterialsSpecular, KHRMaterialsTransmission, KHRMaterialsVolume } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { boxProjectUvs, type BoxUvMapping, type GrainRule } from './agent-finish';
import { frameExtents, grainTargets, partKindOf, type GrainDirection } from './grain-direction';
import type { AgentFinishLibraryInput, LibraryMaterialRow } from './library-material';
import { LIBRARY_SCALE_MAX, LIBRARY_SCALE_MIN } from './library-material';
import {
  CONTRAST_GAMMA_MIN, contrastGamma, decodeLinear, jpegOf, LIBRARY_COLOUR_QUALITY, LIBRARY_MR_QUALITY, LIBRARY_NORMAL_QUALITY, linearToLabExact, tintGain, tintTwoPoint, twoPointBase, viewContrast,
} from './material-tint';
import { patternMaps, type PickPattern } from './photo-pattern';
import { frameMatrix, partFrameOf, partOffsetMm, surfaceCovariance, type FrameKind, type PartFrame } from './part-frame';

/** The colour map's edge a slot is tinted at (the ladder's first rung). */
export const LIBRARY_COLOUR_EDGE = 1024;
/** f4's size ladder (spec S7): colour edge and normal/MR edge per rung; after the last, library textures are dropped. */
export const F4_RUNGS: readonly { colour: number; maps: number }[] = [
  { colour: 1024, maps: 512 }, { colour: 1024, maps: 256 }, { colour: 512, maps: 256 }, { colour: 512, maps: 128 },
];

/** Where a library slot's tint target came from. `NO_REGION`: the row's default colour (A7). */
export type LibraryTargetOrigin = 'pinned' | 'revised' | 'measured' | 'NO_REGION' | 'NO_REGION_DECLARED';
export interface LibraryReference { origin: LibraryTargetOrigin; linear: readonly [number, number, number]; photoContrast: number | null;
  /** OC-34: the asset's own pattern is lowered to the photo's, whatever the row says; never raised. */
  calm?: true;
  /** OC-34: a pile's light tone, at least what the sheen shows. */
  pile?: readonly [number, number, number];
  /** OC-34 (R13): the photo's pattern as seen from a room's distance: a cloth's threads and contrast are fitted to it. */
  view?: number;
  /** OC-44: a warm metal's own base colour, in place of the row's (`metal-tone.ts`). */
  metal?: readonly [number, number, number]; spread?: 'REGION_SPREAD_PAIR' | 'REGION_SPREAD' }

export interface LibraryMaterialReport {
  material: string;
  slug: string;
  revision: number;
  source: string;
  sourceAssetId: string | null;
  tintMode: string;
  /** The target's origin and its colour (sRGB 0–255, one decimal). */
  origin: LibraryTargetOrigin;
  reference: [number, number, number];
  spread?: string;
  /** The target the tint used (linear; after the clip limit or the band clamp). */
  target: [number, number, number];
  gains?: [number, number, number];
  gainSpread?: number;
  chromaKeep?: number;
  contrast?: { photo: number | null; asset: number | null; gamma: number; uncalibrated: true };
  clipped?: number;
  clipSteps?: number;
  twoPoint?: { base: [number, number, number]; vein: [number, number, number]; polarity: string; clamped: boolean };
  repeatMm: [number, number];
  scale: number;
  rotationDeg: 0 | 90;
  frames: Record<FrameKind, number>;
  /** OC-30 step 6b: the known grain direction, and how many parts it turned. */
  grain?: GrainDirection & { parts: number };
  /** OC-35: the pattern taken from the product's photo; `patternOff`: it could not be made and the row's own maps are used. */
  pattern?: PickPattern;
  patternOff?: 'FAILED';
  extensions: string[];
  bytes: { colour: number | null; normal: number | null; mr: number | null };
  edges: { colour: number | null; maps: number | null };
  primitives: number;
}

export interface PreparedLibrary {
  material: string;
  input: AgentFinishLibraryInput;
  /** The tinted colour map at its full edge (JPEG), or null (FACTOR rows, metals, glass). */
  colour: { jpeg: Buffer; width: number; height: number } | null;
  /** The base colour factor (linear; white with a colour map). */
  baseFactor: [number, number, number];
  /** The sheen colour (from the target), when the row has sheen. */
  sheenColour: [number, number, number] | null;
  /** OC-35: the relief of the photo's pattern (JPEG); the slot then has none of the row's maps. */
  ownNormal?: Buffer;
  report: LibraryMaterialReport;
}

const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
const srgb1 = (linear: readonly number[]): [number, number, number] => linear.map((v) => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round(10 * 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)) / 10;
}) as [number, number, number];
const clampScale = (s: number | undefined): number => (s === undefined || !Number.isFinite(s) ? 1 : Math.min(LIBRARY_SCALE_MAX, Math.max(LIBRARY_SCALE_MIN, s)));

/** OC-34 (R13): how far a weave's contrast may be raised, and the steps its threads grow in. */
export const WEAVE_GAMMA_MAX = 1.6;
const WEAVE_STEPS = [1, 1.2, 1.4, 1.7, 2] as const;
/**
 * OC-34 (R13): a cloth is woven coarser or finer than the library's, and from across a room only threads wide enough are seen. The
 * least growth of the tile (at most twice) whose pattern at that distance reaches the photo's, and the contrast that makes up the rest.
 */
async function fitWeave(map: Uint8Array, repeatMm: number, view: number): Promise<{ scale: number; gamma: number } | null> {
  const { data, info } = await sharp(map).resize({ width: LIBRARY_COLOUR_EDGE, height: LIBRARY_COLOUR_EDGE, fit: 'inside', withoutEnlargement: true }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  let best: { scale: number; seen: number } | null = null;
  for (const scale of WEAVE_STEPS) {
    const seen = await viewContrast(data, info.width, info.height, (repeatMm * scale) / info.width);
    if (seen !== null && seen > 0 && (best === null || seen > best.seen)) best = { scale, seen };
    if (best !== null && best.seen >= view) break;
  }
  return best && { scale: best.scale, gamma: Math.min(WEAVE_GAMMA_MAX, Math.max(CONTRAST_GAMMA_MIN, view / best.seen)) };
}

/** The tint of one slot (see the file's comment). `reference`: the target and the photo's contrast (`libraryReference`). */
export async function prepareLibrary(material: string, input: AgentFinishLibraryInput, reference: LibraryReference): Promise<PreparedLibrary> {
  const row = input.row;
  const p = row.params;
  // OC-35: any failure leaves the row's own maps.
  const own = input.pattern && input.maps.colour && row.tintMode === 'GAIN' ? await patternMaps(input.pattern).catch(() => null) : null;
  const fit = !own && reference.view && input.scale === undefined && input.maps.colour && row.tintMode === 'GAIN' ? await fitWeave(input.maps.colour, row.repeatWidthMm, reference.view) : null;
  const scale = own ? 1 : clampScale(fit?.scale ?? input.scale);
  const report: LibraryMaterialReport = {
    material, slug: row.slug, revision: row.revision, source: row.source, sourceAssetId: row.sourceAssetId, tintMode: row.tintMode,
    origin: reference.origin, reference: srgb1(reference.linear), ...(reference.spread ? { spread: reference.spread } : {}),
    target: reference.linear.map(round4) as [number, number, number],
    repeatMm: own ? [round4(own.repeatMm), round4(own.repeatMm)] : [round4(row.repeatWidthMm * scale), round4(row.repeatHeightMm * scale)], scale, rotationDeg: input.rotationDeg ?? 0,
    frames: { world: 0, long: 0, flat: 0, slat: 0 }, extensions: [], bytes: { colour: null, normal: null, mr: null }, edges: { colour: null, maps: null }, primitives: 0,
    ...(own ? { pattern: input.pattern!.pick } : input.pattern ? { patternOff: 'FAILED' as const } : {}),
  };
  let colour: PreparedLibrary['colour'] = null;
  let baseFactor: [number, number, number] = [1, 1, 1];
  let sheenTarget: readonly number[] = reference.linear;
  if (input.maps.colour && row.tintMode === 'GAIN') {
    const image = own ? own.ratio : await decodeLinear(input.maps.colour, LIBRARY_COLOUR_EDGE);
    const matched = contrastGamma(reference.photoContrast, row.contrast);
    const gamma = own ? 1 : fit ? fit.gamma : p.contrastMatch ? matched : reference.calm ? Math.min(1, matched) : 1;
    const t = tintGain(image, reference.linear, p.chromaKeep, gamma);
    colour = { jpeg: await jpegOf(t.srgb, t.width, t.height, LIBRARY_COLOUR_QUALITY), width: t.width, height: t.height };
    sheenTarget = t.target;
    Object.assign(report, {
      target: t.target, gains: t.gains, gainSpread: t.gainSpread, chromaKeep: t.chromaKeep, clipped: t.clipped, clipSteps: t.clipSteps,
      contrast: { photo: reference.photoContrast, asset: row.contrast, gamma: t.gamma, uncalibrated: true as const },
    });
  } else if (input.maps.colour && row.tintMode === 'TWO_POINT' && p.twoPoint) {
    const image = await decodeLinear(input.maps.colour, LIBRARY_COLOUR_EDGE);
    const { base, clamped } = twoPointBase(reference.linear, p.twoPoint.baseBand);
    const t = tintTwoPoint(image, base, p.twoPoint.vein, p.twoPoint.polarity);
    colour = { jpeg: await jpegOf(t.srgb, t.width, t.height, LIBRARY_COLOUR_QUALITY), width: t.width, height: t.height };
    report.target = base.map(round4) as [number, number, number];
    report.twoPoint = { base: base.map(round4) as [number, number, number], vein: p.twoPoint.vein, polarity: p.twoPoint.polarity, clamped };
  } else if (input.maps.colour && row.tintMode === 'FIXED') {
    const { data, info } = await sharp(input.maps.colour).resize({ width: LIBRARY_COLOUR_EDGE, height: LIBRARY_COLOUR_EDGE, fit: 'inside', withoutEnlargement: true }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    colour = { jpeg: await jpegOf(new Uint8Array(data), info.width, info.height, LIBRARY_COLOUR_QUALITY), width: info.width, height: info.height };
    // Its flat fallback (the ladder's last step) is the asset's own mean, not the photo's colour (review item 11).
    const image = await decodeLinear(input.maps.colour, 64);
    const mean = [0, 0, 0];
    for (let p = 0; p < image.width * image.height; p++) for (let c = 0; c < 3; c++) mean[c]! += image.data[p * 3 + c]! / (image.width * image.height);
    report.target = mean.map(round4) as [number, number, number];
  } else if (input.maps.colour && row.tintMode === 'TWO_POINT' && !p.twoPoint) {
    throw new Error(`${row.slug}: TWO_POINT without its two-point parameters`);
  } else if (p.takesColour) {
    baseFactor = [...reference.linear] as [number, number, number];
  } else {
    baseFactor = reference.metal && p.metallic === 1 ? [...reference.metal] : p.baseLinear ?? [...p.defaultLinear];
    report.target = baseFactor.map(round4) as [number, number, number];
  }
  const sheenColour = p.extensions.sheen ? sheenTarget.map((v, c) => Math.min(1, round4(Math.max(v * p.extensions.sheen!.k, reference.pile?.[c] ?? 0)))) as [number, number, number] : null;
  return { material, input, colour, baseFactor, sheenColour, ...(own ? { ownNormal: own.normal } : {}), report };
}

/** glTF sampler values. */
const GL_REPEAT = 10497 as Parameters<TextureInfo['setWrapS']>[0];
const GL_LINEAR = 9729 as NonNullable<Parameters<TextureInfo['setMagFilter']>[0]>;
const GL_LINEAR_MIPMAP_LINEAR = 9987 as NonNullable<Parameters<TextureInfo['setMinFilter']>[0]>;
const wrap = (info: TextureInfo | null): void => {
  info?.setTexCoord(0).setWrapS(GL_REPEAT).setWrapT(GL_REPEAT).setMagFilter(GL_LINEAR).setMinFilter(GL_LINEAR_MIPMAP_LINEAR);
};

/** The maps of one rung: resized copies (JPEG) of the prepared colour and the row's normal and MR maps, when over the edge. */
export async function rungMaps(prepared: PreparedLibrary, rung: { colour: number; maps: number }): Promise<{ colour: { bytes: Uint8Array; mime: string; edge: number } | null; normal: { bytes: Uint8Array; mime: string; edge: number } | null; mr: { bytes: Uint8Array; mime: string; edge: number } | null }> {
  const fit = async (bytes: Uint8Array | undefined, edge: number, quality: number): Promise<{ bytes: Uint8Array; mime: string; edge: number } | null> => {
    if (!bytes) return null;
    const meta = await sharp(bytes).metadata();
    if (meta.format !== 'png' && meta.format !== 'jpeg') throw new Error(`library map is ${meta.format ?? 'unknown'}, not JPEG or PNG`);
    const png = meta.format === 'png';
    const own = Math.max(meta.width ?? 0, meta.height ?? 0);
    if (own <= edge) return { bytes, mime: png ? 'image/png' : 'image/jpeg', edge: own };
    const resized = sharp(bytes).resize({ width: edge, height: edge, fit: 'inside' });
    return { bytes: png ? await resized.png().toBuffer() : await resized.jpeg({ quality }).toBuffer(), mime: png ? 'image/png' : 'image/jpeg', edge };
  };
  return {
    colour: prepared.colour ? await fit(prepared.colour.jpeg, rung.colour, LIBRARY_COLOUR_QUALITY) : null,
    // OC-35: a photo's tile is two to four times as wide as a row's, so its relief keeps twice the edge.
    normal: prepared.ownNormal ? await fit(prepared.ownNormal, rung.maps * 2, LIBRARY_NORMAL_QUALITY) : await fit(prepared.input.maps.normal, rung.maps, LIBRARY_NORMAL_QUALITY),
    mr: prepared.ownNormal ? null : await fit(prepared.input.maps.mr, rung.maps, LIBRARY_MR_QUALITY),
  };
}

/** The pre-finish factors kept on a library slot (A4). */
interface F4Base { baseColor: number[]; roughness: number; metallic: number }

/** Clears a slot's textures and extensions (A12); disposes the textures no other property uses. */
export function clearSlot(material: Material): void {
  const textures: Texture[] = [];
  for (const tex of [material.getBaseColorTexture(), material.getMetallicRoughnessTexture(), material.getNormalTexture(), material.getOcclusionTexture(), material.getEmissiveTexture()]) if (tex) textures.push(tex);
  // A pin's split copy is a clone that shares its source's extension properties (review item 2): detach from this material
  // only, and dispose a property (and the textures only it held) when no other material holds it.
  for (const ext of material.listExtensions()) {
    material.setExtension(ext.extensionName, null);
    if (ext.listParents().some((parent) => parent.propertyType === 'Material')) continue;
    // The extensions f1–f4 write (clearcoat, specular, sheen, transmission, ior, volume) carry no textures.
    ext.dispose();
  }
  material.setBaseColorTexture(null).setMetallicRoughnessTexture(null).setNormalTexture(null).setOcclusionTexture(null).setEmissiveTexture(null);
  for (const tex of textures) {
    if (tex.isDisposed()) continue;
    if (tex.listParents().every((parent) => parent.propertyType === 'Root')) tex.dispose();
  }
}

/** The rule `boxProjectUvs` turns a tile to, from the row's grain rule. */
const ruleOf = (row: LibraryMaterialRow): GrainRule | null => (row.params.grainRule === 'LONG_AXIS' ? 'WOOD_LONG_AXIS' : row.params.grainRule === 'VERTICAL' ? 'FABRIC_VERTICAL' : null);

/**
 * Applies one prepared slot at one rung's maps (null maps: the factors only, the ladder's last step). Returns the primitives
 * that got UVs. Sync; the caller made the rung's maps (`rungMaps`).
 */
export function applyLibrarySlot(doc: Document, material: Material, prepared: PreparedLibrary, maps: Awaited<ReturnType<typeof rungMaps>> | null): number {
  const row = prepared.input.row;
  const p = row.params;
  const extras = (material.getExtras() ?? {}) as Record<string, unknown>;
  const kept = extras.f4Base as F4Base | undefined;
  const base: F4Base = kept ?? { baseColor: [...material.getBaseColorFactor()], roughness: material.getRoughnessFactor(), metallic: material.getMetallicFactor() };
  material.setExtras({ ...extras, f4Base: base, f4Library: { slug: row.slug, revision: row.revision } });
  clearSlot(material);
  const alpha = base.baseColor[3] ?? 1;
  material.setEmissiveFactor([0, 0, 0]);
  if (p.alphaCutoff !== undefined) material.setAlphaMode('MASK').setAlphaCutoff(p.alphaCutoff);
  else material.setAlphaMode('OPAQUE');
  const report = prepared.report;
  report.bytes = { colour: null, normal: null, mr: null };
  report.edges = { colour: null, maps: null };
  const texture = (name: string, m: { bytes: Uint8Array; mime: string }): Texture => doc.createTexture(`${prepared.material}-lib-${name}`).setImage(m.bytes).setMimeType(m.mime);
  if (maps?.colour) {
    material.setBaseColorTexture(texture('colour', maps.colour)); wrap(material.getBaseColorTextureInfo());
    material.setBaseColorFactor([1, 1, 1, alpha]);
    report.bytes.colour = maps.colour.bytes.byteLength; report.edges.colour = maps.colour.edge;
  } else {
    // Without its colour map (the ladder's last step) a GAIN or TWO_POINT slot shows its target as a flat colour.
    const flat = prepared.colour ? report.target : prepared.baseFactor;
    material.setBaseColorFactor([flat[0]!, flat[1]!, flat[2]!, alpha]);
  }
  material.setMetallicFactor(p.metallic).setRoughnessFactor(maps?.mr ? 1 : p.roughness);
  if (maps?.mr) {
    material.setMetallicRoughnessTexture(texture('mr', maps.mr)); wrap(material.getMetallicRoughnessTextureInfo());
    report.bytes.mr = maps.mr.bytes.byteLength; report.edges.maps = maps.mr.edge;
  }
  if (maps?.normal) {
    material.setNormalTexture(texture('normal', maps.normal)); wrap(material.getNormalTextureInfo());
    material.setNormalScale(prepared.ownNormal ? 1 : p.normalScale);
    report.bytes.normal = maps.normal.bytes.byteLength; report.edges.maps = maps.normal.edge;
  }
  const e = p.extensions;
  if (e.specular !== undefined) material.setExtension('KHR_materials_specular', doc.createExtension(KHRMaterialsSpecular).createSpecular().setSpecularFactor(e.specular));
  if (e.sheen && prepared.sheenColour) {
    material.setExtension('KHR_materials_sheen', doc.createExtension(KHRMaterialsSheen).createSheen().setSheenColorFactor(prepared.sheenColour).setSheenRoughnessFactor(e.sheen.roughness));
  }
  if (e.clearcoat) material.setExtension('KHR_materials_clearcoat', doc.createExtension(KHRMaterialsClearcoat).createClearcoat().setClearcoatFactor(1).setClearcoatRoughnessFactor(e.clearcoat.roughness));
  if (e.transmission) {
    const t = e.transmission;
    material.setExtension('KHR_materials_transmission', doc.createExtension(KHRMaterialsTransmission).createTransmission().setTransmissionFactor(t.factor));
    material.setExtension('KHR_materials_ior', doc.createExtension(KHRMaterialsIOR).createIOR().setIOR(t.ior));
    const volume = doc.createExtension(KHRMaterialsVolume).createVolume().setThicknessFactor(t.thicknessMm / 1000);
    if (t.attenuation) volume.setAttenuationColor(t.attenuation).setAttenuationDistance(t.attenuationDistanceM ?? 1);
    material.setExtension('KHR_materials_volume', volume);
  }
  report.extensions = material.listExtensions().map((x) => x.extensionName).sort();
  // UVs: only when a map is on the slot. Per part (node), its own frame; a per-part offset from the node's name.
  report.frames = { world: 0, long: 0, flat: 0, slat: 0 };
  report.primitives = 0;
  delete report.grain;
  if (!maps || (!maps.colour && !maps.normal && !maps.mr)) return 0;
  const repeat: [number, number] = report.repeatMm;
  const rotation = report.rotationDeg;
  const angle = row.grainAngleDeg === null ? null : (row.grainAngleDeg + rotation) % 180;
  // A photo's pattern lies as the photo has it: up stays up.
  const rule = prepared.ownNormal ? null : ruleOf(row);
  const mapping: BoxUvMapping = { angle: rule === null ? null : angle, rule };
  const grain = rule === 'WOOD_LONG_AXIS' ? prepared.input.grain : undefined;
  if (grain) report.grain = { ...grain, parts: 0 };
  const root = doc.getRoot();
  const seen = new Set<object>();
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || seen.has(mesh)) continue;
    seen.add(mesh);
    const prims = mesh.listPrimitives().filter((prim) => prim.getMaterial() === material);
    if (prims.length === 0) continue;
    const world = node.getWorldMatrix();
    const { frame, positions } = nodeGeometry(mesh.listPrimitives(), world);
    report.frames[frame.kind]++;
    const kind = grain ? partKindOf(frameExtents(positions, frame)) : null;
    const targets = grain && kind ? grainTargets(kind, grain) : null;
    if (targets) report.grain!.parts++;
    // Fronts whose grain runs up are cut from one sheet: one offset for all of them (a pinned copy too), so the figure runs on over the gaps.
    const sheet = targets !== null && kind === 'front' && grain!.front === 'vertical';
    const matrix = frameMatrix(frame, world, partOffsetMm(sheet ? prepared.input.material : node.getName(), repeat));
    for (const prim of prims) if (boxProjectUvs(doc, prim, matrix, repeat, targets ? { ...mapping, targets } : mapping)) report.primitives++;
  }
  return report.primitives;
}

/** A part's frame from all its triangle primitives, in world millimetres. */
export const nodeFrame = (primitives: readonly Primitive[], world: mat4 | null): PartFrame => nodeGeometry(primitives, world).frame;
function nodeGeometry(primitives: readonly Primitive[], world: mat4 | null): { frame: PartFrame; positions: number[] } {
  const positions: number[] = [];
  const order: number[] = [];
  for (const prim of primitives) {
    if (prim.getMode() !== Primitive.Mode.TRIANGLES) continue;
    const position = prim.getAttribute('POSITION');
    const array = position?.getArray();
    if (!position || !array) continue;
    const offset = positions.length / 3;
    for (let v = 0; v < position.getCount(); v++) {
      const x = array[v * 3]!, y = array[v * 3 + 1]!, z = array[v * 3 + 2]!;
      const w = world
        ? [world[0] * x + world[4] * y + world[8] * z + world[12], world[1] * x + world[5] * y + world[9] * z + world[13], world[2] * x + world[6] * y + world[10] * z + world[14]]
        : [x, y, z];
      positions.push(w[0]! * 1000, w[1]! * 1000, w[2]! * 1000);
    }
    const indices = prim.getIndices()?.getArray();
    const count = indices ? indices.length : position.getCount();
    for (let i = 0; i < count; i++) order.push(offset + (indices ? Number(indices[i]) : i));
  }
  return { frame: partFrameOf(surfaceCovariance(positions, order)), positions };
}

/** L* of a linear colour (for the two-region rule). */
export const lightnessOf = (linear: readonly number[]): number => linearToLabExact(linear)[0];
