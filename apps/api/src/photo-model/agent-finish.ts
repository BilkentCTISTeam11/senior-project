/**
 * OC-17 part A4 (spec §7): what FINISH does to the chosen build's GLB before it becomes the version's `build.glb`.
 *
 *  1. Clearcoat by the F0 rule (`final_render.py:19-24`): a material with roughness ≤ 0.12 gets `KHR_materials_clearcoat`
 *     (factor 1, coat roughness 0.03) and its own roughness becomes max(r, 0.18) (OC-22: 0.15 before, the owner's
 *     reference render's 0.18, so the grain of a swatch under the coat is not mirrored away).
 *  2. Photo swatches (`swatch-tile.ts`): up to `AGENT_FINISH_MAX_CANDIDATES` swatches of one material are its candidates,
 *     in the agent's order (`swatchTextureOf`: the first that passes, else the best window inside a reflective one). For an
 *     accepted swatch the material's base colour texture is the seamless tile (JPEG), the colour factor white, and every
 *     primitive of the material gets box-projected UVs in world millimetres, one repeat per the tile's real size. A refused
 *     swatch leaves the flat colour; the report says why.
 *     OC-21c (`sc-3`): a used candidate whose tile is under its `minEdge` is applied all the same and marked `lowResolution`.
 *  3. The size cap: over `maxBytes` the textures are made again at half their edge, then dropped (clearcoat stays).
 *
 * Pure (no storage, no database), deterministic, and run in its own thread (`finish-thread.ts`, D1). Neither extension is
 * marked required: a viewer without them shows the flat material. A GLB that needs nothing comes back as the same bytes.
 *
 * OC-27 step 1: the finish's version (`input.finish`, absent `f1`). `f1` is everything above, byte for byte. `f2` adds B1 (the
 * swatch's mean colour set per channel to its reference: a pin, a colour this round's revision chose, or the colour measured
 * on the material's overview regions; with none it keeps f1's colour, `swatch-tile.ts`, spec §4.2a) and B2: box UVs that read
 * the same from outside every face (`dominantFace`, `faceUv`), and a tile turned so that its streaks follow the material's
 * rule (`grainRuleOf`, `faceTarget`). The report then says `version: 'f2'` and records both per swatch.
 * OC-27 §5.0b (architect item 8): `f2` also gives each matte fabric (`takesFabricSpecular`: soft class, not leather or suede,
 * roughness at least 0.7, no clearcoat, not a metal) `KHR_materials_specular` at `FABRIC_SPECULAR_FACTOR`, never marked
 * required, so the render and the in-app viewer show the fabric's colour without a neutral reflection veil over it. The
 * report lists them (`specular`, absent when none); `f1` writes none.
 */
import { Accessor, Document, NodeIO, Primitive, TextureInfo, type Material, type mat4 } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsClearcoat, KHRMaterialsSpecular } from '@gltf-transform/extensions';
import sharp from 'sharp';
import type { ColourPin } from './agent-colour';
import type { GrainReading } from './swatch-grain';
import { FABRIC_NAME, FABRIC_SPECULAR_FACTOR, normaliseMaterialName, takesFabricSpecular, WOOD_NAME } from './material-class';
import {
  combineColourRegions, COLOUR_REGION_MAX, DECLARED_FAR_DELTA_E, deltaE2000, finishFromF2, laterFinishOf, linearToLab, linearToSrgb255, measureColourRegion, swatchTextureOf, SWATCH_MAX_EDGE, type ColourRegionRefusal,
  type FinishVersion, type SwatchNormalisation, type SwatchReference, type SwatchRegion,
} from './swatch-tile';
import type { AgentFinishLibraryInput } from './library-material';
import { applyLibrarySlot, F4_RUNGS, lightnessOf, prepareLibrary, rungMaps, type LibraryMaterialReport, type LibraryReference, type PreparedLibrary } from './library-apply';
import { logContrast } from './material-tint';

/** The F0 rule. */
export const CLEARCOAT_MAX_ROUGHNESS = 0.12;
export const CLEARCOAT_FACTOR = 1;
export const CLEARCOAT_ROUGHNESS = 0.03;
/** OC-22: the base under the coat at least this rough (0.15 before; the owner's reference render, `combo.py`, used 0.18). */
export const CLEARCOAT_BASE_MIN_ROUGHNESS = 0.18;
/** Swatches of one material past this many are recorded as `SWATCH_DUPLICATE` and not read. */
export const AGENT_FINISH_MAX_CANDIDATES = 3;
/** The edges a texture is tried at before it is dropped for the size cap. */
const TEXTURE_EDGES = [SWATCH_MAX_EDGE, SWATCH_MAX_EDGE / 2] as const;

export interface AgentFinishSwatchInput {
  material: string;
  /** The stored set photo the swatch names (as `zoom` reads it), or null when it could not be read. */
  photo: Uint8Array | null;
  region: SwatchRegion;
  widthMm: number;
  /**
   * OC-21c (`sc-3` only): the least longer edge the texture of this candidate should have (`swatchMinimums`, by its
   * photo). A used candidate whose tile is smaller is still applied, and the report says so (`lowResolution`).
   */
  minEdge?: number;
}
export interface AgentFinishInput {
  glb: Uint8Array;
  swatches: AgentFinishSwatchInput[];
  maxBytes: number;
  /**
   * OC-21 B: the vendor's exact colours, set on their materials before anything else (`colourPins`). A swatch of a pinned
   * material is held to the pinned colour; a pinned metal takes no swatch (`SWATCH_PINNED_METAL`) and no clearcoat.
   */
  pins?: ColourPin[];
  /**
   * OC-25: the materials of a metal part whose exact colour a revision released (the agent sets the colour, nothing pins it):
   * like a pinned metal, no swatch (`SWATCH_PINNED_METAL`) and no clearcoat.
   */
  metals?: string[];
  /** OC-27 step 1: the finish's version; absent is `f1` (the finish as it was). */
  finish?: FinishVersion;
  /**
   * OC-30 step 1 (`f4` only; earlier versions ignore it): library materials by GLB material, rows and runtime map bytes
   * resolved by the caller (`library-store.ts`). A library slot takes no swatch (`SWATCH_LIBRARY`), no F0 clearcoat and no
   * fabric specular: its row decides. Absent or empty: f4 finishes as f3 (the report says f4).
   */
  library?: AgentFinishLibraryInput[];
  /** OC-30 step 1 (`f4`): the library release the caller resolved rows from, recorded in the report (absent: null). */
  libraryVersion?: string;
  /**
   * OC-27 §4.2a (`f2` only; `f1` ignores it): overview regions whose measured colour is a material's reference when no pin and
   * no revised colour sets it (`measureColourRegion`), at most `COLOUR_REGION_MAX` per material, in the agent's order.
   */
  colourRegions?: AgentFinishColourRegionInput[];
  /**
   * OC-27 §4.2a correction 4 (`f2` only): the materials whose colour a revision released or changed in this round. Their
   * declared colour (explicitly chosen) is the reference, ahead of a measured one.
   */
  revised?: string[];
}
/** One colour region (§4.2a): its material, the stored set photo it names (null: unreadable), its index, the region in its pixels. */
export interface AgentFinishColourRegionInput {
  material: string;
  photo: Uint8Array | null;
  /** The photo's index in the set (the record names it). */
  index: number;
  region: SwatchRegion;
  /** The photo is a close-up (the CLOSEUP slot): never a colour region (`REGION_CLOSE_UP`). */
  closeUp?: boolean;
}
export type AgentFinishSwatchCode = 'APPLIED' | 'SWATCH_GLARE' | 'SWATCH_COLOUR' | 'SWATCH_UNREADABLE' | 'SWATCH_MIXED' | 'SWATCH_NO_MATERIAL' | 'SWATCH_DUPLICATE' | 'SWATCH_TOO_LARGE' | 'SWATCH_PINNED_METAL' | 'SWATCH_LIBRARY';
/**
 * Closed keys; numbers only, nothing of the photo itself. One per material (its candidates together), plus one
 * `SWATCH_NO_MATERIAL` per swatch of a material the GLB lacks and one `SWATCH_DUPLICATE` per candidate past the third.
 */
export interface AgentFinishSwatchReport {
  material: string;
  code: AgentFinishSwatchCode;
  deltaE: number | null;
  /** The used (or, refused, the first readable) region's L* less the declared colour's. */
  deltaL: number | null;
  glare: number | null;
  reflection: number | null;
  /** How many candidates the material had, which one was used (0 the first), and whether a window inside it was used. */
  candidates: number;
  candidate: number | null;
  window: boolean;
  /** The region used, in its photo's pixels (the candidate's own, or the window); null when refused. */
  region: SwatchRegion | null;
  edge: number | null;
  repeatMm: [number, number] | null;
  textureBytes: number | null;
  primitives: number;
  /** OC-21c (`sc-3`): set when the used candidate's tile (before the size cap) is under its `minEdge`: the tile's longer edge and the minimum. */
  lowResolution?: { edge: number; min: number };
  /**
   * OC-27 B1, `f2` only (§4.2a "Record"): the reference's source (`pinned`, `revised`, `measured`, or none), which guards held
   * the region, their values and what the normalisation did. Absent under `f1`.
   */
  normalise?: SwatchNormalisation;
  /** OC-27 §4.2a, `f2` only, a material whose reference fell to its colour regions: what they measured. */
  measured?: MeasuredReport;
  /** OC-27 §5.0i, `f3` only: the content guard's share of the used (or, refused, the first readable) patch. */
  mixed?: number;
  /**
   * OC-27 B2, `f2` only, an applied swatch: the measured streak direction (`angle` null: isotropic, "grain: none"), the rule
   * the tile was turned to (null: the material's name says neither wood nor fabric), and whether it was turned.
   */
  grain?: GrainReading & { rule: GrainRule | null; turned: boolean };
  /**
   * OC-27 §5.0f, `f2` only, an applied swatch whose repeat was under its material's least (`SWATCH_MIN_REPEAT_MM`): the repeat
   * its region and width gave (`askedMm`) and the least it was raised to; `repeatMm` is then the raised one. Absent otherwise.
   */
  repeatRaised?: { askedMm: [number, number]; minMm: number };
}
/**
 * OC-27 §4.2a "Record": a material's colour regions as measured. Per region its photo and box, `MEASURED` or why it gives no
 * colour, and its colour (sRGB 0-255, one decimal); the material's colour from them (`combineColourRegions`; null: none), the
 * largest distance between two of them, `REGION_SPREAD` when they disagree, and the declared colour's CIEDE2000 (kL = 1) from
 * the measured one with `declaredFar` above `DECLARED_FAR_DELTA_E` (the agent misread the colour; the measured value wins).
 */
export interface MeasuredReport {
  regions: { photo: number; x0: number; y0: number; x1: number; y1: number; code: 'MEASURED' | ColourRegionRefusal | 'REGION_EXTRA'; colour: [number, number, number] | null }[];
  colour: [number, number, number] | null;
  spread: number | null;
  code: 'REGION_SPREAD' | null;
  declaredDeltaE: number | null;
  declaredFar: boolean;
}
export interface AgentFinishReport {
  clearcoat: string[];
  swatches: AgentFinishSwatchReport[];
  /** The texture edge the GLB was written with; null without a texture. */
  textureEdge: number | null;
  /** False: the GLB is the build's own bytes. */
  changed: boolean;
  /** Set when the GLB could not be finished at all (it is then the build's own bytes). A closed code. */
  error: AgentFinishError | null;
  /** OC-21 B: the materials whose colour (and metal preset) was set to the vendor's exact colour. Absent without pins. */
  pinned?: string[];
  /** OC-21 B: the copies made where a pinned material was shared with parts the vendor did not name (`<material>_<hex>`). */
  split?: string[];
  /** OC-27 step 1: the finish's version when it is not `f1` (absent: `f1`, as every report before it). */
  version?: 'f2' | 'f3' | 'f4';
  /**
   * OC-30 step 1 (`f4` only, always present under f4): the library release, each library slot's report, the entries whose
   * material the GLB lacks or that a pinned metal holds, and the ladder rung used (0 the first; null: no library texture).
   */
  library?: { version: string | null; materials: LibraryMaterialReport[]; refused: { material: string; code: 'LIBRARY_NO_MATERIAL' | 'LIBRARY_PINNED_METAL' | 'LIBRARY_DUPLICATE' | 'LIBRARY_UNREADABLE' }[]; rung: number | null };
  /** OC-27 §5.0b (`f2` only): the matte fabrics given `KHR_materials_specular` at `FABRIC_SPECULAR_FACTOR`. Absent: none. */
  specular?: string[];
  /** OC-36: the finish failed with the patterns cut from the photos and was made without them. */
  patternsDropped?: true;
}
/**
 * Why a finish kept the build's own bytes: `GLB_UNREADABLE` (gltf-transform could not read or write it), `GLB_TOO_LARGE`
 * (over the cap even without textures), `TIMEOUT`, `MEMORY`, `INPUT`, `FAILED` (the thread; any other fault).
 */
export type AgentFinishError = 'GLB_UNREADABLE' | 'GLB_TOO_LARGE' | 'TIMEOUT' | 'MEMORY' | 'INPUT' | 'FAILED';
export interface AgentFinishOutput { glb: Uint8Array; report: AgentFinishReport }

/** glTF sampler values (WebGL enums); `TextureInfo`'s static records are typed loosely. */
const GL_REPEAT = 10497 as Parameters<TextureInfo['setWrapS']>[0];
const GL_LINEAR = 9729 as NonNullable<Parameters<TextureInfo['setMagFilter']>[0]>;
const GL_LINEAR_MIPMAP_LINEAR = 9987 as NonNullable<Parameters<TextureInfo['setMinFilter']>[0]>;
const VEC2 = 'VEC2' as Parameters<Accessor['setType']>[0];
const SCALAR = 'SCALAR' as Parameters<Accessor['setType']>[0];

const io = (): NodeIO => new NodeIO().registerExtensions(ALL_EXTENSIONS);
const nameOf = (material: Material, index: number): string => material.getName() || `material${index}`;

interface Accepted { material: string; jpeg: Buffer; width: number; height: number; repeatMm: [number, number]; report: AgentFinishSwatchReport; mapping?: BoxUvMapping }

/** The finish of one build's GLB (see the file's comment). Never throws. */
export async function finishAgentGlb(input: AgentFinishInput): Promise<AgentFinishOutput> {
  // OC-27 §5.0i: `f3` is `f2` with the content guard (in `swatchTextureOf`); the report names the version.
  const f2 = finishFromF2(input.finish);
  const later = laterFinishOf(input.finish);
  const version = later ? { version: later } : {};
  // OC-30 step 1: under f4 the report always carries the library block (the release, even when no slot used it).
  const f4 = input.finish === 'f4';
  const libraryBlock: NonNullable<AgentFinishReport['library']> = { version: input.libraryVersion ?? null, materials: [], refused: [], rung: null };
  const libraryReport = f4 ? { library: libraryBlock } : {};
  // A return of the build's own bytes applied no library slot: its block lists none (review item 5).
  const unchanged = (report: Partial<AgentFinishReport>): AgentFinishOutput => {
    libraryBlock.materials = [];
    libraryBlock.rung = null;
    return { glb: input.glb, report: { clearcoat: [], swatches: [], textureEdge: null, changed: false, error: null, ...report, ...version, ...libraryReport } };
  };
  try {
    const probe = await io().readBinary(input.glb);
    // OC-21 B: the vendor's colours first (a shared material split off for the named parts), so the swatch guards and the
    // clearcoat rule see the pinned colour and roughness.
    const pins = input.pins ?? [];
    const pinOutcome = applyPins(probe, pins);
    const materials = probe.getRoot().listMaterials();
    // Two materials of one name: the first is the one a swatch names (as `applySwatch` and `applyClearcoat` take it).
    const byName = new Map<string, Material>();
    materials.forEach((material, index) => { if (!byName.has(nameOf(material, index))) byName.set(nameOf(material, index), material); });
    const metals = new Set([...pinOutcome.metals, ...(input.metals ?? [])]);
    // OC-30 step 1 (`f4`): the library slots (a pinned split copy inherits its material's entry), never a metal a pin or a
    // revision holds. Empty under f1–f3.
    const slots = f4 ? librarySlots(input, byName, metals, libraryBlock) : new Map<string, AgentFinishLibraryInput>();
    const glossy = [...byName].filter(([name, material]) => !metals.has(name) && !slots.has(name) && material.getRoughnessFactor() <= CLEARCOAT_MAX_ROUGHNESS).map(([name]) => name);
    // OC-27 §5.0b (`f2` only): the matte fabrics' low specular, read after the pins (roughness and metallic as they end up).
    const specular = f2 ? [...byName].filter(([name, material]) => !metals.has(name) && !slots.has(name) && !glossy.includes(name)
      && takesFabricSpecular(name, material.getMetallicFactor(), material.getRoughnessFactor())).map(([name]) => name) : [];
    const specularReport = specular.length > 0 ? { specular } : {};
    const pinned = pinOutcome.applied.length > 0 ? { pinned: pinOutcome.applied, ...(pinOutcome.split.length > 0 ? { split: pinOutcome.split } : {}) } : {};

    // The swatches, by material in the order of their first swatch: up to three candidates each, the colour held to the
    // material's declared one.
    const reports: AgentFinishSwatchReport[] = [];
    const accepted: Accepted[] = [];
    const blank = (material: string, code: AgentFinishSwatchCode): AgentFinishSwatchReport =>
      ({ material, code, deltaE: null, deltaL: null, glare: null, reflection: null, candidates: 0, candidate: null, window: false, region: null, edge: null, repeatMm: null, textureBytes: null, primitives: 0 });
    const groups = new Map<string, AgentFinishSwatchInput[]>();
    for (const swatch of input.swatches) {
      if (!byName.has(swatch.material)) { reports.push(blank(swatch.material, 'SWATCH_NO_MATERIAL')); continue; }
      if (metals.has(swatch.material)) { reports.push(blank(swatch.material, 'SWATCH_PINNED_METAL')); continue; }
      if (slots.has(swatch.material)) { reports.push(blank(swatch.material, 'SWATCH_LIBRARY')); continue; }
      const group = groups.get(swatch.material) ?? [];
      if (group.length >= AGENT_FINISH_MAX_CANDIDATES) { reports.push(blank(swatch.material, 'SWATCH_DUPLICATE')); continue; }
      group.push(swatch);
      groups.set(swatch.material, group);
    }
    for (const [name, group] of groups) {
      // The guards compare with the material's colour after pins. OC-27 B1 (`f2`, §4.2a correction 4): the target is a pin,
      // else a colour this round's revision released or changed, else the colour measured on the material's regions, else none.
      const factor = byName.get(name)!.getBaseColorFactor();
      const declared = linearToSrgb255(factor);
      const resolved = f2 ? await referenceOf(name, [factor[0], factor[1], factor[2]], pinOutcome.own, input) : null;
      const texture = await swatchTextureOf(group, declared, SWATCH_MAX_EDGE, later ?? 'f1', resolved?.reference ?? null);
      const report: AgentFinishSwatchReport = {
        ...blank(name, texture.ok ? 'APPLIED' : texture.code), deltaE: texture.deltaE, deltaL: texture.deltaL,
        glare: texture.glare?.glare ?? null, reflection: texture.glare?.reflection ?? null, candidates: group.length,
        ...(texture.ok ? { candidate: texture.candidate, window: texture.window, region: { ...texture.region } } : {}),
      };
      const minEdge = texture.ok ? group[texture.candidate]?.minEdge : undefined;
      if (texture.ok && minEdge !== undefined && Math.max(texture.width, texture.height) < minEdge) report.lowResolution = { edge: Math.max(texture.width, texture.height), min: minEdge };
      let mapping: BoxUvMapping | undefined;
      if (f2) {
        if (texture.normalise) report.normalise = texture.normalise;
        if (texture.mixed !== undefined) report.mixed = texture.mixed;
        if (resolved?.measured) report.measured = resolved.measured;
        if (texture.ok) {
          const rule = grainRuleOf(name);
          const angle = texture.grain?.angle ?? null;
          mapping = { angle: rule === null ? null : angle, rule };
          if (texture.grain) report.grain = { ...texture.grain, rule, turned: rule !== null && angle !== null };
        }
      }
      // OC-27 §5.0f (`f2`): a repeat under its material's least is raised to it, both sides by one factor (recorded).
      const repeat = texture.ok && f2 ? raisedRepeat(name, texture.repeatMm) : null;
      if (texture.ok && repeat) report.repeatRaised = { askedMm: [texture.repeatMm[0], texture.repeatMm[1]], minMm: repeat.minMm };
      reports.push(report);
      if (texture.ok) accepted.push({ material: name, jpeg: texture.jpeg, width: texture.width, height: texture.height, repeatMm: repeat?.repeatMm ?? texture.repeatMm, report, ...(mapping ? { mapping } : {}) });
    }
    // OC-30 step 1 (`f4`): each library slot tinted once at its full edge (A13); the rungs only resize.
    // A slot whose maps cannot be read or tinted is refused alone (`LIBRARY_UNREADABLE`); the rest of the finish goes on.
    const prepared: PreparedLibrary[] = [];
    for (const [name, entry] of slots) {
      try {
        const item = await prepareLibrary(name, entry, await libraryReferenceOf(name, entry, byName.get(name)!, pinOutcome, input));
        await rungMaps(item, F4_RUNGS[0]!);
        prepared.push(item);
      } catch {
        libraryBlock.refused.push({ material: name, code: 'LIBRARY_UNREADABLE' });
        // Its swatch was set aside for the library: the slot keeps its flat colour, as a refused swatch does.
      }
    }
    libraryBlock.materials = prepared.map((item) => item.report);
    if (glossy.length === 0 && accepted.length === 0 && pinOutcome.applied.length === 0 && specular.length === 0 && prepared.length === 0) return unchanged({ swatches: reports });

    // f1–f3 (and f4 without a library slot): the swatch edges. f4 with library slots: F4_RUNGS (colour, then normal/MR edges).
    const rungs: ({ colour: number; maps: number } | null)[] = prepared.length > 0 ? [...F4_RUNGS, null] : [...TEXTURE_EDGES.map((edge) => ({ colour: edge, maps: edge })), null];
    for (const [rungIndex, rung] of rungs.entries()) {
      const edge = rung === null ? null : rung.colour;
      const used = edge === null ? [] : accepted;
      const textures = await Promise.all(used.map(async (swatch) => (Math.max(swatch.width, swatch.height) <= edge!
        ? { ...swatch, edge: Math.max(swatch.width, swatch.height) }
        : { ...swatch, jpeg: await sharp(swatch.jpeg).resize({ width: edge!, height: edge!, fit: 'inside' }).jpeg({ quality: 85 }).toBuffer(), edge: edge! })));
      const libraryMaps = await Promise.all(prepared.map((item) => (rung === null ? Promise.resolve(null) : rungMaps(item, rung))));
      const doc = await io().readBinary(input.glb);
      applyPins(doc, pins);
      applyClearcoat(doc, new Set(glossy));
      applySpecular(doc, new Set(specular));
      for (const swatch of textures) {
        swatch.report.primitives = applySwatch(doc, swatch.material, swatch.jpeg, swatch.repeatMm, swatch.mapping);
        swatch.report.edge = swatch.edge;
        swatch.report.repeatMm = swatch.repeatMm;
        swatch.report.textureBytes = swatch.jpeg.byteLength;
      }
      if (prepared.length > 0) {
        const named = firstByName(doc);
        prepared.forEach((item, i) => applyLibrarySlot(doc, named.get(item.material)!, item, libraryMaps[i]!));
        libraryBlock.rung = rung === null ? null : rungIndex;
      }
      const glb = await io().writeBinary(doc);
      // Without textures and still over the cap (never with the real cap, which the build is held to): the build's own bytes.
      if (edge === null && glb.byteLength > input.maxBytes) {
        for (const swatch of accepted) Object.assign(swatch.report, { code: 'SWATCH_TOO_LARGE', edge: null, repeatMm: null, textureBytes: null, primitives: 0 });
        return unchanged({ swatches: reports, error: 'GLB_TOO_LARGE' });
      }
      if (glb.byteLength <= input.maxBytes || edge === null) {
        if (edge === null) for (const swatch of accepted) Object.assign(swatch.report, { code: 'SWATCH_TOO_LARGE', edge: null, repeatMm: null, textureBytes: null, primitives: 0 });
        if (edge === null && glossy.length === 0 && pinOutcome.applied.length === 0 && specular.length === 0 && prepared.length === 0) return unchanged({ swatches: reports });
        return {
          glb, report: { clearcoat: glossy, swatches: reports, textureEdge: textures.length > 0 ? Math.max(...textures.map((t) => t.edge)) : null, changed: true, error: null, ...pinned, ...version, ...specularReport, ...libraryReport },
        };
      }
    }
    return unchanged({ swatches: reports, error: 'FAILED' });
  } catch {
    return unchanged({ error: 'GLB_UNREADABLE' });
  }
}

/** The first material of each name (as `applySwatch` and `applyClearcoat` take it). */
function firstByName(doc: Document): Map<string, Material> {
  const out = new Map<string, Material>();
  doc.getRoot().listMaterials().forEach((material, index) => { if (!out.has(nameOf(material, index))) out.set(nameOf(material, index), material); });
  return out;
}

/**
 * OC-30 step 1 (`f4`, architect A8): the library slots by material name. An entry's material, and every split copy a pin made
 * of it (`<material>_<hex>`), takes the entry; an entry whose material the GLB lacks, a second entry of one material, and a
 * material a pin or a revision holds as a metal are refused (recorded).
 */
function librarySlots(input: AgentFinishInput, byName: ReadonlyMap<string, Material>, metals: ReadonlySet<string>, block: NonNullable<AgentFinishReport['library']>): Map<string, AgentFinishLibraryInput> {
  const out = new Map<string, AgentFinishLibraryInput>();
  const copies = (material: string): string[] => (input.pins ?? []).filter((pin) => pin.material === material).map((pin) => `${pin.material}_${pin.hex.slice(1)}`).filter((name) => byName.has(name));
  for (const entry of input.library ?? []) {
    if (out.has(entry.material) || block.refused.some((r) => r.material === entry.material && r.code === 'LIBRARY_DUPLICATE')) {
      block.refused.push({ material: entry.material, code: 'LIBRARY_DUPLICATE' });
      continue;
    }
    if (!byName.has(entry.material)) { block.refused.push({ material: entry.material, code: 'LIBRARY_NO_MATERIAL' }); continue; }
    for (const name of [entry.material, ...copies(entry.material)]) {
      if (metals.has(name)) { block.refused.push({ material: name, code: 'LIBRARY_PINNED_METAL' }); continue; }
      out.set(name, entry);
    }
  }
  return out;
}

/**
 * OC-30 step 1 (`f4`, spec S6 with architect A2 and A7): a library slot's tint target, in order: its own pin's colour (a
 * split copy: its pin's), a colour this round's revision chose, the colour its regions measure (as f2's `referenceOf`; two
 * regions too far apart give the one whose L* is nearer the row's default colour, `REGION_SPREAD_PAIR`), else the row's
 * default colour (`NO_REGION`). The photo's contrast is the median `logContrast` of the readable regions (null without one).
 */
async function libraryReferenceOf(name: string, entry: AgentFinishLibraryInput, material: Material, pins: { own: readonly string[]; split: readonly string[] }, input: AgentFinishInput): Promise<LibraryReference> {
  const factor = material.getBaseColorFactor();
  const own: [number, number, number] = [factor[0], factor[1], factor[2]];
  if (entry.reference) {
    // OC-30 step 2: the pick already read and guarded the regions; only a chosen colour goes before it.
    const { photoContrast } = entry.reference, calm = { ...(entry.reference.calm ? { calm: true as const } : {}), ...(entry.reference.view ? { view: entry.reference.view } : {}) };
    // OC-44: a warm metal in a colour somebody chose has exactly that one.
    const chosen = { linear: own, photoContrast, ...calm, ...(entry.reference.metal ? { metal: own } : {}) };
    if (pins.own.includes(name) || pins.split.includes(name)) return { origin: 'pinned', ...chosen };
    if ((input.revised ?? []).includes(entry.material)) return { origin: 'revised', ...chosen };
    return { ...entry.reference };
  }
  const regions = (input.colourRegions ?? []).filter((region) => region.material === entry.material).slice(0, COLOUR_REGION_MAX);
  const colours: [number, number, number][] = [];
  const contrasts: number[] = [];
  for (const region of regions) {
    if (region.closeUp || !region.photo) continue;
    const reading = await measureColourRegion(region.photo, region.region);
    if (!reading.ok) continue;
    colours.push(reading.linear);
    try {
      contrasts.push(await logContrast(region.photo, { x0: Math.round(region.region.x0), y0: Math.round(region.region.y0), x1: Math.round(region.region.x1), y1: Math.round(region.region.y1) }));
    } catch { /* unreadable crop: no contrast from it */ }
  }
  contrasts.sort((a, b) => a - b);
  const photoContrast = contrasts.length > 0 ? contrasts[Math.floor((contrasts.length - 1) / 2)]! : null;
  if (pins.own.includes(name) || pins.split.includes(name)) return { origin: 'pinned', linear: own, photoContrast };
  if ((input.revised ?? []).includes(entry.material)) return { origin: 'revised', linear: own, photoContrast };
  const combined = combineColourRegions(colours);
  if (combined.linear) return { origin: 'measured', linear: combined.linear, photoContrast, ...(combined.code ? { spread: combined.code } : {}) };
  if (colours.length === 2) {
    const aim = lightnessOf(entry.row.params.defaultLinear);
    const nearer = [...colours].sort((a, b) => Math.abs(lightnessOf(a) - aim) - Math.abs(lightnessOf(b) - aim))[0]!;
    return { origin: 'measured', linear: nearer, photoContrast, spread: 'REGION_SPREAD_PAIR' };
  }
  return { origin: 'NO_REGION', linear: entry.row.params.defaultLinear, photoContrast: null };
}

/**
 * OC-27 §4.2a correction 4: a material's reference under `f2`, in order: a pin set its own colour (`pinned`); a revision
 * released or changed its colour in this round (`revised`); its colour regions measure a colour (`measured`, with what they
 * measured); none. `factor`: the material's colour after pins, linear. A region on a close-up photo is refused unread; past
 * `COLOUR_REGION_MAX` per material, recorded as `REGION_EXTRA` and not read.
 */
async function referenceOf(name: string, factor: [number, number, number], pinnedOwn: readonly string[], input: AgentFinishInput): Promise<{ reference: SwatchReference | null; measured?: MeasuredReport }> {
  if (pinnedOwn.includes(name)) return { reference: { source: 'pinned', linear: factor } };
  if ((input.revised ?? []).includes(name)) return { reference: { source: 'revised', linear: factor } };
  const regions = (input.colourRegions ?? []).filter((entry) => entry.material === name);
  if (regions.length === 0) return { reference: null };
  const rows: MeasuredReport['regions'] = [];
  const colours: [number, number, number][] = [];
  for (const [i, entry] of regions.entries()) {
    const box = { photo: entry.index, x0: entry.region.x0, y0: entry.region.y0, x1: entry.region.x1, y1: entry.region.y1 };
    if (i >= COLOUR_REGION_MAX) { rows.push({ ...box, code: 'REGION_EXTRA', colour: null }); continue; }
    const reading = entry.closeUp ? { ok: false as const, code: 'REGION_CLOSE_UP' as const }
      : entry.photo ? await measureColourRegion(entry.photo, entry.region) : { ok: false as const, code: 'REGION_UNREADABLE' as const };
    if (!reading.ok) { rows.push({ ...box, code: reading.code, colour: null }); continue; }
    colours.push(reading.linear);
    rows.push({ ...box, code: 'MEASURED', colour: srgb1(reading.linear) });
  }
  const combined = combineColourRegions(colours);
  const declaredDeltaE = combined.linear ? Math.round(deltaE2000(linearToLab(factor), linearToLab(combined.linear)) * 100) / 100 : null;
  const measured: MeasuredReport = {
    regions: rows, colour: combined.linear ? srgb1(combined.linear) : null, spread: combined.spread, code: combined.code, declaredDeltaE,
    declaredFar: declaredDeltaE !== null && declaredDeltaE > DECLARED_FAR_DELTA_E,
  };
  return { reference: combined.linear ? { source: 'measured', linear: combined.linear } : null, measured };
}
const srgb1 = (linear: readonly number[]): [number, number, number] => linearToSrgb255(linear).map((v) => Math.round(v * 10) / 10) as [number, number, number];

/**
 * OC-21 B: each pin's colour (linear, alpha kept) and, for a metal, its metallic and roughness. Only the pin's parts take
 * it: when other parts use the material too, the named parts get a copy (`<material>_<hex>`) and only the copy is pinned.
 * Returns the pins applied (by their material), the material names now pinned metallic, and the copies made. Deterministic,
 * so each read of the same GLB gets the same names. OC-27: `own`, the materials whose own colour a pin set (not a copy), so
 * that B1 can record that the swatch of one was normalised to the vendor's colour.
 */
export function applyPins(doc: Document, pins: readonly ColourPin[]): { applied: string[]; metals: string[]; split: string[]; own: string[] } {
  const out = { applied: [] as string[], metals: [] as string[], split: [] as string[], own: [] as string[] };
  const root = doc.getRoot();
  for (const pin of pins) {
    const material = root.listMaterials().find((entry, index) => nameOf(entry, index) === pin.material);
    if (!material) continue;
    const users: { node: string; primitive: Primitive }[] = [];
    for (const node of root.listNodes()) {
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) if (primitive.getMaterial() === material) users.push({ node: node.getName(), primitive });
    }
    const named = users.filter((user) => pin.parts.includes(user.node));
    if (named.length === 0) continue;
    let target = material;
    if (named.length < users.length) {
      target = material.clone().setName(`${pin.material}_${pin.hex.slice(1)}`);
      for (const user of named) user.primitive.setMaterial(target);
      out.split.push(target.getName());
    } else if (!out.own.includes(pin.material)) {
      out.own.push(pin.material);
    }
    target.setBaseColorFactor([pin.linear[0], pin.linear[1], pin.linear[2], material.getBaseColorFactor()[3] ?? 1]);
    if (pin.metallic !== null) target.setMetallicFactor(pin.metallic);
    if (pin.roughness !== null) target.setRoughnessFactor(pin.roughness);
    out.applied.push(pin.material);
    if (pin.metallic !== null) out.metals.push(target.getName());
  }
  return out;
}

/** The F0 clearcoat on the named materials. */
export function applyClearcoat(doc: Document, names: ReadonlySet<string>): void {
  if (names.size === 0) return;
  const extension = doc.createExtension(KHRMaterialsClearcoat);
  const seen = new Set<string>();
  doc.getRoot().listMaterials().forEach((material, index) => {
    const name = nameOf(material, index);
    // The first material of a name only, as a swatch names it.
    if (seen.has(name)) return;
    seen.add(name);
    if (!names.has(name)) return;
    material.setExtension('KHR_materials_clearcoat', extension.createClearcoat().setClearcoatFactor(CLEARCOAT_FACTOR).setClearcoatRoughnessFactor(CLEARCOAT_ROUGHNESS));
    material.setRoughnessFactor(Math.max(material.getRoughnessFactor(), CLEARCOAT_BASE_MIN_ROUGHNESS));
  });
}

/** OC-27 §5.0b (`f2`): `KHR_materials_specular` at `FABRIC_SPECULAR_FACTOR` on the named materials (the first of a name), not required. */
export function applySpecular(doc: Document, names: ReadonlySet<string>): void {
  if (names.size === 0) return;
  const extension = doc.createExtension(KHRMaterialsSpecular);
  const seen = new Set<string>();
  doc.getRoot().listMaterials().forEach((material, index) => {
    const name = nameOf(material, index);
    if (seen.has(name)) return;
    seen.add(name);
    if (!names.has(name)) return;
    material.setExtension('KHR_materials_specular', extension.createSpecular().setSpecularFactor(FABRIC_SPECULAR_FACTOR));
  });
}

/**
 * The texture on the material, its colour white, and box UVs on every triangle primitive that uses it. Returns how many
 * primitives got UVs. OC-27 B2: with `mapping` (`f2`) the UVs are `faceUv`'s; without it (`f1`) `boxUv`'s, as before.
 */
export function applySwatch(doc: Document, name: string, jpeg: Uint8Array, repeatMm: readonly [number, number], mapping?: BoxUvMapping): number {
  const root = doc.getRoot();
  const index = root.listMaterials().findIndex((material, i) => nameOf(material, i) === name);
  const material = root.listMaterials()[index];
  if (!material) return 0;
  const texture = doc.createTexture(`${name}-swatch`).setImage(jpeg).setMimeType('image/jpeg');
  material.setBaseColorTexture(texture);
  material.getBaseColorTextureInfo()!
    .setTexCoord(0)
    .setWrapS(GL_REPEAT).setWrapT(GL_REPEAT)
    .setMagFilter(GL_LINEAR).setMinFilter(GL_LINEAR_MIPMAP_LINEAR);
  const alpha = material.getBaseColorFactor()[3] ?? 1;
  material.setBaseColorFactor([1, 1, 1, alpha]);
  let count = 0;
  // A mesh placed by several nodes takes the first node's placement. A stored build has one node per mesh and no transform:
  // the worker bakes forma's instancing out before storing it (OC-26).
  const placed = new Map<object, mat4>();
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (mesh && !placed.has(mesh)) placed.set(mesh, node.getWorldMatrix());
  }
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMaterial() !== material) continue;
      if (boxProjectUvs(doc, primitive, placed.get(mesh) ?? null, repeatMm, mapping)) count++;
    }
  }
  return count;
}

/** The axis (0 x, 1 y, 2 z) a triangle faces most, by its geometric normal. */
export function dominantAxis(a: readonly number[], b: readonly number[], c: readonly number[]): 0 | 1 | 2 {
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const n = [Math.abs(u[1]! * v[2]! - u[2]! * v[1]!), Math.abs(u[2]! * v[0]! - u[0]! * v[2]!), Math.abs(u[0]! * v[1]! - u[1]! * v[0]!)];
  return n[0]! >= n[1]! && n[0]! >= n[2]! ? 0 : n[1]! >= n[2]! ? 1 : 2;
}

/**
 * Box UVs for one point in world millimetres on the face of `axis`: a top or bottom (y) takes x across and z down, a front or
 * back (z) x across and height up, a side (x) z across and height up; one repeat is `repeatMm` (the tile's real size).
 */
export function boxUv(p: readonly number[], axis: 0 | 1 | 2, repeatMm: readonly [number, number]): [number, number] {
  const [x, y, z] = p as [number, number, number];
  if (axis === 1) return [x / repeatMm[0], z / repeatMm[1]];
  if (axis === 2) return [x / repeatMm[0], -y / repeatMm[1]];
  return [z / repeatMm[0], -y / repeatMm[1]];
}

// ------------------------------------------------------------------------------------------------- OC-27 B2 (`f2`)

/**
 * B2's rule for a material (spec §4.3 "Target direction"), by its name: wood runs along its part's long axis; fabric's
 * streaks run vertical on vertical faces and front to back on horizontal ones. A name that says neither gets no rule: its
 * tile is not turned (the sign fix still applies).
 */
/**
 * OC-27 §5.0f (`f2` only): the least repeat a texture is shown at, per material class (`grainRuleOf`), in mm on its shorter
 * side. The repeat comes from the agent's `width_mm`, which nothing checks: paid run 5e548f91's wood swatch said 38 mm for a
 * 640 px region of a post close-up (about half the post's real width), and the window and the cross-fade band made it 15.2
 * mm, a grain repeated many times along every post. The least lies under every repeat the owner has seen without complaint
 * (wood 49.6 mm in run 4a58fb15, the sehpa's walnut 160-200 mm; fabric 56-80 mm), so those are unchanged. Other materials
 * (stone, metal, a name that says neither) have no least.
 */
export const SWATCH_MIN_REPEAT_MM: Readonly<Record<GrainRule, number>> = { WOOD_LONG_AXIS: 40, FABRIC_VERTICAL: 20 };
/** The repeat raised to the material's least (both sides by one factor, so the tile keeps its shape); null when it is not under it. */
export function raisedRepeat(material: string, repeatMm: readonly [number, number]): { repeatMm: [number, number]; minMm: number } | null {
  const rule = grainRuleOf(material);
  if (rule === null) return null;
  const least = SWATCH_MIN_REPEAT_MM[rule];
  const shorter = Math.min(repeatMm[0], repeatMm[1]);
  if (!(shorter > 0) || shorter >= least) return null;
  const k = least / shorter;
  return { repeatMm: [Math.round(repeatMm[0] * k * 100) / 100, Math.round(repeatMm[1] * k * 100) / 100], minMm: least };
}

export type GrainRule = 'WOOD_LONG_AXIS' | 'FABRIC_VERTICAL';
export function grainRuleOf(material: string): GrainRule | null {
  const name = normaliseMaterialName(material);
  const wood = WOOD_NAME.test(name), fabric = FABRIC_NAME.test(name);
  return wood === fabric ? null : wood ? 'WOOD_LONG_AXIS' : 'FABRIC_VERTICAL';
}

/** B2's input to the box projection (`f2`): the tile's measured streak angle (null: isotropic or no rule) and the rule. */
export interface BoxUvMapping { angle: number | null; rule: GrainRule | null;
  /** OC-30 step 6b (`f4`): the direction known for a face axis (0 across, 90 down), in place of the rule's. */
  targets?: Partial<Record<0 | 1 | 2, number>> }

/** The axis a triangle faces most (as `dominantAxis`, the same ties) and the sign of its geometric normal on that axis. */
export function dominantFace(a: readonly number[], b: readonly number[], c: readonly number[]): { axis: 0 | 1 | 2; sign: 1 | -1 } {
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const m = n.map(Math.abs);
  const axis: 0 | 1 | 2 = m[0]! >= m[1]! && m[0]! >= m[2]! ? 0 : m[1]! >= m[2]! ? 1 : 2;
  return { axis, sign: n[axis]! >= 0 ? 1 : -1 };
}

/** The world axes a face's across (s) and down (t) directions lie along: a top or bottom x and z, a front or back x and y, a side z and y. */
const FACE_AXES: Readonly<Record<0 | 1 | 2, readonly [0 | 1 | 2, 0 | 1 | 2]>> = { 0: [2, 1], 1: [0, 2], 2: [0, 1] };

/**
 * B2: the streak direction a face should show (degrees in its own across/down frame as seen from outside, from across
 * towards down). Fabric: 90 on every face (down a vertical face; on a top or bottom, down is front to back). Wood: along the
 * longer of the part's two extents in the face (`extents` in mm, x y z); on a face across the part's long axis (an end) that
 * is still the face's longer side, and equal sides take 0 (across).
 */
export function faceTarget(rule: GrainRule, axis: 0 | 1 | 2, extents: readonly number[]): number {
  if (rule === 'FABRIC_VERTICAL') return 90;
  const [s, t] = FACE_AXES[axis];
  return extents[t]! > extents[s]! ? 90 : 0;
}

/**
 * B2: box UVs for a point in world mm on the face (`axis`, `sign`) that read the same from outside every face. The across
 * and down coordinates are `boxUv`'s, with across negated on the +x, −z and −y faces (whose `boxUv` image is mirrored from
 * outside). Then turned by `turnDeg` in millimetres, before dividing by the repeat (repeats need not be square): a streak at
 * angle φ in the tile shows at φ − turn on the face.
 */
export function faceUv(p: readonly number[], axis: 0 | 1 | 2, sign: 1 | -1, repeatMm: readonly [number, number], turnDeg = 0): [number, number] {
  const [x, y, z] = p as [number, number, number];
  let s = axis === 0 ? z : x;
  const t = axis === 1 ? z : -y;
  if ((axis === 0 && sign > 0) || (axis !== 0 && sign < 0)) s = -s;
  if (turnDeg === 0) return [s / repeatMm[0], t / repeatMm[1]];
  const r = (turnDeg * Math.PI) / 180;
  const cos = Math.cos(r), sin = Math.sin(r);
  return [(s * cos - t * sin) / repeatMm[0], (s * sin + t * cos) / repeatMm[1]];
}

/** The turn that takes a tile's streaks at `angle` to the face's target, in (−90, 90] (orientations repeat every 180°). */
export function turnTo(angle: number, target: number): number {
  let d = (angle - target) % 180;
  if (d <= -90) d += 180;
  if (d > 90) d -= 180;
  return d;
}

const apply = (m: mat4 | null, x: number, y: number, z: number): [number, number, number] => (m
  ? [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]
  : [x, y, z]);

/**
 * Writes TEXCOORD_0 by box projection. A vertex whose triangles face different axes is split, one copy per axis (the
 * vertex keyed by itself and its axis), so the vertex count grows only along the box's edges; every other attribute is
 * copied. Only `@gltf-transform/core` accessors. False for a primitive that is not triangles or has morph targets.
 * OC-27 B2: with `mapping` (`f2`) a vertex is keyed by itself, its axis and its face's sign (`v*6+axis*2+sign`), its UVs are
 * `faceUv`'s, and an applied rule turns the tile per face towards `faceTarget` (the part's extents: this primitive's world box).
 */
export function boxProjectUvs(doc: Document, primitive: Primitive, world: mat4 | null, repeatMm: readonly [number, number], mapping?: BoxUvMapping): boolean {
  if (primitive.getMode() !== Primitive.Mode.TRIANGLES || primitive.listTargets().length > 0) return false;
  const position = primitive.getAttribute('POSITION');
  if (!position) return false;
  const count = position.getCount();
  const indices = primitive.getIndices();
  const indexArray = indices?.getArray() ?? null;
  const order: number[] = [];
  for (let i = 0; i < (indexArray ? indexArray.length : count); i++) order.push(indexArray ? Number(indexArray[i]) : i);
  if (order.length % 3 !== 0) return false;
  const p = position.getArray()!;
  const mm = new Float64Array(count * 3);
  for (let v = 0; v < count; v++) {
    const w = apply(world, p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
    mm[v * 3] = w[0] * 1000; mm[v * 3 + 1] = w[1] * 1000; mm[v * 3 + 2] = w[2] * 1000;
  }
  const at = (v: number): number[] => [mm[v * 3]!, mm[v * 3 + 1]!, mm[v * 3 + 2]!];
  const keyed = new Map<number, number>();
  const from: number[] = [];
  const axes: (0 | 1 | 2)[] = [];
  const signs: (1 | -1)[] = [];
  const next = new Uint32Array(order.length);
  if (!mapping) {
    for (let t = 0; t < order.length; t += 3) {
      const axis = dominantAxis(at(order[t]!), at(order[t + 1]!), at(order[t + 2]!));
      for (let k = 0; k < 3; k++) {
        const v = order[t + k]!;
        const key = v * 3 + axis;
        let to = keyed.get(key);
        if (to === undefined) {
          to = from.length;
          keyed.set(key, to);
          from.push(v);
          axes.push(axis);
        }
        next[t + k] = to;
      }
    }
  } else {
    for (let t = 0; t < order.length; t += 3) {
      const { axis, sign } = dominantFace(at(order[t]!), at(order[t + 1]!), at(order[t + 2]!));
      for (let k = 0; k < 3; k++) {
        const v = order[t + k]!;
        const key = v * 6 + axis * 2 + (sign > 0 ? 1 : 0);
        let to = keyed.get(key);
        if (to === undefined) {
          to = from.length;
          keyed.set(key, to);
          from.push(v);
          axes.push(axis);
          signs.push(sign);
        }
        next[t + k] = to;
      }
    }
  }
  const buffer = position.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const old = new Set<Accessor>();
  for (const semantic of primitive.listSemantics()) {
    if (semantic === 'TEXCOORD_0') continue;
    const source = primitive.getAttribute(semantic)!;
    const size = source.getElementSize();
    const array = source.getArray()!;
    const Ctor = array.constructor as new (length: number) => typeof array;
    const copy = new Ctor(from.length * size);
    for (let i = 0; i < from.length; i++) for (let c = 0; c < size; c++) copy[i * size + c] = array[from[i]! * size + c]!;
    primitive.setAttribute(semantic, doc.createAccessor(source.getName()).setType(source.getType()).setArray(copy).setNormalized(source.getNormalized()).setBuffer(buffer));
    old.add(source);
  }
  const uv = new Float32Array(from.length * 2);
  if (!mapping) {
    for (let i = 0; i < from.length; i++) {
      const [u, v] = boxUv(at(from[i]!), axes[i]!, repeatMm);
      uv[i * 2] = u; uv[i * 2 + 1] = v;
    }
  } else {
    // The part's extents in mm (this primitive's world box), for the wood rule; one turn per axis.
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < count; v++) for (let c = 0; c < 3; c++) { low[c] = Math.min(low[c]!, mm[v * 3 + c]!); high[c] = Math.max(high[c]!, mm[v * 3 + c]!); }
    const extents = [0, 1, 2].map((c) => (count > 0 ? high[c]! - low[c]! : 0));
    const { angle, rule, targets } = mapping;
    const turns = ([0, 1, 2] as const).map((axis) => (angle !== null && rule !== null ? turnTo(angle, targets?.[axis] ?? faceTarget(rule, axis, extents)) : 0));
    for (let i = 0; i < from.length; i++) {
      const [u, v] = faceUv(at(from[i]!), axes[i]!, signs[i]!, repeatMm, turns[axes[i]!]!);
      uv[i * 2] = u; uv[i * 2 + 1] = v;
    }
  }
  const previousUv = primitive.getAttribute('TEXCOORD_0');
  if (previousUv) old.add(previousUv);
  primitive.setAttribute('TEXCOORD_0', doc.createAccessor('TEXCOORD_0').setType(VEC2).setArray(uv).setBuffer(buffer));
  if (indices) old.add(indices);
  primitive.setIndices(doc.createAccessor().setType(SCALAR).setArray(from.length > 65_535 ? next : Uint16Array.from(next)).setBuffer(buffer));
  // An accessor no other primitive uses is dropped, so the file does not carry both copies.
  for (const accessor of old) if (accessor.listParents().every((parent) => parent === doc.getRoot())) accessor.dispose();
  return true;
}
