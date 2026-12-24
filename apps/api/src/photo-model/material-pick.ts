/**
 * OC-30 step 2 (S2.3 to S2.7): the library material of each material of a build, chosen by code from its name and its colour
 * regions on the photos. Runs in the finish thread (loops over pixels); reads no storage: it gets the library's rows and
 * answers with slugs. Deterministic for the same inputs. No photo pixel leaves it, only numbers.
 */
import type { Document } from '@gltf-transform/core';
import { NodeIO, Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { directionOnFacing, facingOfRegion, grainPickOf, saidDirection, settleGrain, woodPartsOf, type GrainFacing, type GrainPick, type WoodPart } from './grain-direction';
import { LIBRARY_CLASSES, type LibraryClass, type LibraryMaterialRow } from './library-material';
import { backedGlass, GLASS_WORDS, saysClear, saysOpaque } from './glass-backing';
import { ANSWER_MAX, looksGlassy, familyOfWord, GRAIN_WORDS, METAL_FAMILY, isPearly, isSeeThroughName, wordsOfName, namedMaterial, NAMELESS_METALLIC, type FinishWord, type MaterialFamily } from './material-families';
import { metalColour, metalReading, toneBefore, type MetalTone } from './metal-tone';
import { linearToLabExact, SRGB8_TO_LINEAR, logContrast, labToLinear, viewContrast, within, type SaidColour } from './material-tint';
import { shareOnMask, type PhotoMask } from './photo-mask';
import { findPattern, PATTERN_OFF, pickPatternOf, type PatternKind, type PatternOff, type PickPattern } from './photo-pattern';
import { readBoard, type Reach } from './region-reach';
import { grainOf, type GrainReading } from './swatch-grain';
import {
  colourRegionErosion, COLOUR_REGION_MAX, combineColourRegions, deltaE2000, measureColourRegion, mixedShare, SWATCH_F2_DELTA_E_KL, SWATCH_F2_GUARDS, SWATCH_MIXED_MAX_SHARE,
  type ColourRegionRefusal, type SwatchRegion,
} from './swatch-tile';

export interface PickRegionInput { material: string; photo: Uint8Array | null; index: number; region: SwatchRegion; closeUp?: boolean;
  /** OC-30 step 6b: the photo is a FRONT one, and the part the agent says the region is on (`sc-5f`). */
  front?: boolean; part?: string }
export interface MaterialPickInput {
  glb: Uint8Array;
  rows: LibraryMaterialRow[];
  regions: PickRegionInput[];
  /** What the agent said a material is (`answeredFamilies`), read before the material's own name. */
  answers?: Record<string, string>;
  /** A revision's base picks, by material: kept as they are (S2.8). The caller leaves out what the request asks to change. */
  kept?: MaterialPick[];
  /** The vendor's exact colours: a material all of whose parts are pinned is settled; one shared with other parts is not. */
  pins?: { material: string; parts: string[] }[];
  /** Materials whose colour this round's revision sets, and released metals: the build's colour is theirs, whatever the photos show. */
  chosen?: string[];
  /** OC-30 step 6 (`sc-5f`): the product masks that may doubt a region, by photo, and the materials whose regions are believed whatever a mask says. */
  masks?: PhotoMask[];
  believed?: string[];
  /** OC-34 (`sc-5g`): a wood's tint is read on the board around its box, frosted glass and black marble take their own rows. Older versions pick as before. */
  boards?: boolean;
  /** OC-34 (R13): millimetres a pixel at the product, by photo, from the measured table. */
  mmPerPx?: Record<number, number>;
  /** OC-35: photos whose measured scales disagree: no pattern is taken from them. */
  uneven?: number[];
  /** OC-34 (R14): the colours the vendor's hint says in words. */
  said?: readonly SaidColour[];
}

/** A region's verdict: read and used, or why not. `REGION_COLOUR`: far in hue and chroma from the colour the build declares. */
export type PickRegionCode = 'ACCEPTED' | ColourRegionRefusal | 'REGION_COLOUR' | 'REGION_EXTRA' | 'REGION_OFF_PRODUCT';
export interface PickRegionReport { photo: number; x0: number; y0: number; x1: number; y1: number; code: PickRegionCode; lab: [number, number, number] | null; contrast: number | null;
  /** `sc-5f`: the share of its pixels on the product's mask. Absent: no usable mask. */
  onMask?: number;
  /** Step 6b: the share of a glare veil taken off its colour (1: nothing of the material's own was left, it was not used). */
  veil?: number;
  /** OC-34, wood: the same wood around the box, whose mean colour and contrast the tint takes (`region-reach.ts`). `lab` stays the box's. */
  board?: Reach & { lab: [number, number, number]; contrast: number };
  /** Step 6b, wood: its streaks in the photo (degrees from right towards down), when they read clearly, and the facing they were read on. */
  streaks?: number;
  facing?: GrainFacing;
}
export type PickReason =
  | 'TEXTURE' | 'QUIET' | 'PLAIN_CLASS' | 'PLAIN_MEASURED' | 'PLAIN_UNNAMED' | 'METAL' | 'GLASS' | 'FAMILY_FALLBACK' | 'NO_LIBRARY_LOOK';
/** `revised`: the build's own colour, because the vendor chose it. */
export type PickOrigin = 'measured' | 'revised' | 'NO_REGION' | 'NO_REGION_DECLARED';
export interface PickReference { origin: PickOrigin; linear: [number, number, number]; photoContrast: number | null;
  /** OC-34 (R7), leather: its row's mottling is held to what the photo shows. */
  calm?: true;
  /** OC-34 (R13), cloth: the photo's pattern as seen from a room's distance. */
  view?: number;
  /** OC-34 (R9), velvet: the pile's light tone, which its sheen shows over the dark one. */
  pile?: [number, number, number];
  /** OC-44: a warm metal's own base colour, in place of its row's. */
  metal?: [number, number, number];
  /** OC-34 (R14): held to a colour word of the vendor's hint. */
  said?: true; spread?: 'REGION_SPREAD_PAIR' | 'REGION_SPREAD' }
export interface MaterialPick {
  material: string;
  /** What it was read as, and from what. */
  family: string | null;
  class: LibraryClass | null;
  named: 'answer' | 'name' | 'metallic' | 'none';
  finishes: FinishWord[];
  /** The library material, or null: the build's own material stays. */
  slug: string | null;
  /** The library row's revision (null without one). */
  revision: number | null;
  reason: PickReason;
  reference: PickReference;
  regions: PickRegionReport[];
  /** The features the variant was picked by (`contrast` null: no region could tell). */
  features: { lab: [number, number, number]; contrast: number | null };
  /** The share of the model's surface this material covers. */
  area: number;
  /** What the build declared, so a revision sees whether its colour or gloss was changed since. */
  declared: { linear: [number, number, number]; roughness: number };
  /** What the agent said the material is, when it did (`answeredFamilies`): a revision reads it again. */
  answer?: string;
  /** OC-44: a glass nothing is seen through (it says so, or it lies on a solid body): a gloss surface in its colour. */
  opaque?: true;
  /** Its colour is the vendor's: nothing to ask about it. */
  settled?: true;
  /** Taken from the base version of a revision, not picked again (S2.8). */
  kept?: true;
  /** `sc-5f`: half or more of the regions it was read from lie off the product's mask. They are used all the same; the agent is asked once. */
  offProduct?: true;
  /** Step 6b, wood: which way the grain runs, measured or said. Absent: along each part's longer side. */
  grain?: GrainPick;
  /** OC-35, cloth and leather: where the photos show its pattern; or why the row keeps its own. */
  pattern?: PickPattern;
  patternOff?: PatternOff;
}
export interface MaterialPickOutput { picks: MaterialPick[] }

/** `sc-5f`: a region is on the product from this share of its eroded pixels on the mask. */
export const PICK_ON_MASK_MIN = 0.9;
/** The content guard and the contrast are not read under this L*: noise and reflections are all there is. */
export const PICK_DARK_L = 30;
/** The least short side of an eroded region whose contrast is a pattern and not the shading across a thin part (px, 1080 px photo). */
export const PICK_CONTRAST_MIN_SIDE = 24;
/** The contrast from which `wood` alone, or a lacquered species, shows its grain. */
export const PICK_PATTERN_MIN = 0.06;
/** The build's roughness bounds of the plain sub-variants. */
export const PICK_GLOSS_MAX = 0.2;
export const PICK_SATIN_MAX = 0.42;
/**
 * Step 6b (B1): shade keeps C* / (L* + 16) and a veil of mirrored light lowers it. A region lighter than the clearest one of its material
 * with less than this share of its ratio is veiled; the clearest one must have a colour to compare (C*) and light enough to read (`PICK_DARK_L`).
 */
export const PICK_VEIL_RATIO = 0.75;
export const PICK_VEIL_MIN_CHROMA = 8;
/** More white than this share, or a fit further off than this share of the region's light: not this material under a lamp (a pale floor reads so). It is not used. */
export const PICK_VEIL_MAX_SHARE = 0.5;
export const PICK_VEIL_MAX_RESIDUAL = 0.05;
/** Classes whose reading has rules of its own, or no diffuse colour. */
const NO_VEIL_CLASSES: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['stone', 'metal', 'glass', 'mirror']);
/** Under this declared L* an iron, steel or unnamed metal is a coat of paint, not bare metal. */
export const PICK_DARK_METAL_L = 35;
const PICK_SMOKED_GLASS_L = 50;
/** Up to this roughness, or see-through, the Turkish `cam` is read as glass and not as pine. */
const BRUSHED_METAL_MIN = 0.2;

/** A build's colour or roughness this far from the base's was changed by the revision. */
const REPAINT_DELTA_E = 2;
const REPAINT_ROUGHNESS = 0.05;
/** A perfectly flat region reads 0: a pattern that is not there, not one that could not be read. */
const CONTRAST_LEAST = 0.001;

/** Classes that are never textured. */
const PLAIN_CLASSES: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['lacquer', 'laminate', 'ceramic', 'concrete', 'plastic', 'other']);
/** Classes whose colour is dyed or painted: the build's declared colour stands in for a missing region (S2.7). */
const DYED_CLASSES: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['fabric', 'leather', 'lacquer', 'laminate', 'ceramic', 'concrete', 'plastic', 'rug', 'other']);

/**
 * OC-39: without a region a wood or a stone takes its row's colour, because a build's guess of one is often off. A declared colour
 * this far from the row's is no guess at it but another colour (a green-stained oak), and it stands.
 */
export const NO_REGION_FAR_DELTA_E = 25;
const farFrom = (a: readonly [number, number, number], b: readonly [number, number, number]): boolean => deltaE2000(linearToLabExact([...a]), linearToLabExact([...b])) > NO_REGION_FAR_DELTA_E;

/**
 * How each textured variant looks in a photo (L*, C*, contrast), by slug: the variant nearest a material's features is picked.
 * Set by hand from the assets and the batch-1 photos (S2.6: in-sample for those products).
 */
export const VARIANT_SIGNATURES: Readonly<Record<string, readonly [number, number, number | null]>> = {
  'wood.oak.light': [72, 19, 0.08], 'wood.oak.natural': [56, 36, 0.14], 'wood.oak.rustic': [68, 19, 0.2],
  'wood.walnut.natural': [45, 23, 0.12], 'wood.walnut.streaky': [50, 19, 0.4], 'wood.teak': [62, 40, 0.1], 'wood.maple': [80, 20, 0.04], 'wood.pine': [72, 30, 0.15], 'wood.dark': [20, 9, 0.2],
  'stone.marble.black-veined': [8, 2, 0.5], 'stone.marble.black-fine': [8, 2, 0.5], 'stone.marble.white-grey': [90, 2, 0.08], 'stone.marble.beige': [78, 14, 0.1], 'stone.travertine.beige': [74, 17, 0.15],
  'leather.smooth.brown': [35, 25, null], 'leather.smooth.black': [12, 2, null],
};
/** Variants known by a strong pattern (knots, streaks): never picked when no region could show one. */
const STRONG_PATTERN: ReadonlySet<string> = new Set(['wood.oak.rustic', 'wood.walnut.streaky']);
/** A wood whose own rows have no knots takes the knotty board, tinted to its colour; pine has its own. */
const KNOTTY = 'wood.oak.rustic';
/** Finish words in the order they decide: a pattern before a shade (`light knotty oak` is knotty). */
const FINISH_ORDER: readonly FinishWord[] = ['rustic', 'fluted', 'smoked', 'cathedral', 'veined', 'coarse', 'brushed', 'polished', 'light', 'dark', 'natural'];
/** The variant a finish word names outright. */
const BY_FINISH: Readonly<Record<string, Partial<Record<FinishWord, string>>>> = {
  oak: { rustic: 'wood.oak.rustic', light: 'wood.oak.light', natural: 'wood.oak.natural', cathedral: 'wood.oak.natural' }, walnut: { veined: 'wood.walnut.streaky', cathedral: 'wood.walnut.streaky', natural: 'wood.walnut.natural' },
  marble: { dark: 'stone.marble.black-veined', light: 'stone.marble.white-grey' }, leather: { dark: 'leather.smooth.black' },
  woven: { coarse: 'fabric.woven.coarse' }, fabric: { coarse: 'fabric.woven.coarse' }, glass: { fluted: 'glass.fluted', smoked: 'glass.smoked' }, steel: { polished: 'metal.chrome' },
  wood: { dark: 'wood.dark' }, gold: { brushed: 'metal.brass.brushed', polished: 'metal.gold.polished' },
};

/** OC-34 (R2): black marble on furniture is sparse; the dense asset is the fallback of a pool without the sparse one. */
const BLACK_DENSE = 'stone.marble.black-veined';
const BLACK_FINE = 'stone.marble.black-fine';
/** OC-34 (R10): even leather, and leather with a pearl of its own. */
const LEATHER_EVEN = 'leather.even';
const LEATHER_PEARL = 'leather.pearl';
/** The rows only `sc-5g` knows how to pick. */
const OWN_ROWS: ReadonlySet<string> = new Set([BLACK_FINE, LEATHER_EVEN, LEATHER_PEARL]);
/** A leather whose photo shows less pattern than this is even (Leather004: 0.025; the two mottled hides: 0.15; shade in a photo adds some). */
export const PICK_EVEN_LEATHER = 0.1;
/** OC-34 (R11): a woven cloth whose photo shows this much pattern is the coarse row (0.45) and not the fine one (0.08): halfway between, in ratio. */
export const PICK_COARSE_WEAVE = 0.19;
/** … and a cloth's row this loud (chenille 0.61) is held to its photo, as a leather's is. A quiet one is not: a photo from afar blurs a weave away. */
export const PICK_LOUD_CLOTH = 0.2;
/** OC-34 (R9): brushed velvet has two tones; a region this far (L*) under the middle one is in the shade. */
export const PICK_PILE_SHADE_L = 15;
/** OC-34 (R12): a cloth reading this far (L*) over the middle one is in the sun. */
export const PICK_SUN_L = 20;
/** Black: this dark in the build and, with the room in its polish, up to this light in the photo; and no hue of its own. */
export const PICK_BLACK_DECLARED_L = 25;
export const PICK_BLACK_L = 48;
export const PICK_BLACK_CHROMA = 6;

/** OC-35: a round looks for this many patterns at most, the largest materials' (the finish has 30 s). */
export const PICK_PATTERNS_MAX = 3;
/** OC-35: the light tone of a pile, over its dark one (L*), at most: more reads as patches again. */
export const PICK_PILE_LIGHT_L = 25;

const round = (v: number, d = 4): number => Math.round(v * 10 ** d) / 10 ** d;
const lab1 = (linear: readonly number[]): [number, number, number] => linearToLabExact(linear).map((v) => round(v, 1)) as [number, number, number];
const chroma = (lab: readonly number[]): number => Math.hypot(lab[1]!, lab[2]!);

interface Read { report: PickRegionReport; linear: [number, number, number] | null; board?: [number, number, number]; streaks?: GrainReading | null; given?: PickRegionInput; tones?: Tones; view?: number | null }
/** The darkest and the lightest fifth of a region of pile. */
interface Tones { dark: [number, number, number]; light: [number, number, number] }

/** One region read, content-guarded and (unless `free`) held to the declared colour (S2.3). Never throws. */
async function readRegion(entry: PickRegionInput, declared: readonly number[], free: boolean, veined: boolean, wood: boolean, board: false | { on?: (strip: Reach) => boolean }, pile: boolean, mm: number | null): Promise<Read> {
  const x0 = Math.round(entry.region.x0), y0 = Math.round(entry.region.y0), x1 = Math.round(entry.region.x1), y1 = Math.round(entry.region.y1);
  const box = { photo: entry.index, x0, y0, x1, y1 };
  const no = (code: PickRegionCode, lab: [number, number, number] | null = null): Read => ({ report: { ...box, code, lab, contrast: null }, linear: null });
  if (entry.closeUp) return no('REGION_CLOSE_UP');
  if (!entry.photo) return no('REGION_UNREADABLE');
  const reading = await measureColourRegion(entry.photo, { x0, y0, x1, y1 });
  if (!reading.ok) return no(reading.code);
  const lab = linearToLabExact(reading.linear);
  try {
    const e = colourRegionErosion({ x0, y0, x1, y1 });
    const { data, info } = await sharp(entry.photo).extract({ left: x0 + e, top: y0 + e, width: x1 - x0 - 2 * e, height: y1 - y0 - 2 * e }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const image = { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
    if (lab[0] >= PICK_DARK_L && !veined && (await mixedShare(image)) > SWATCH_MIXED_MAX_SHARE) return no('REGION_MIXED', lab1(reading.linear));
    const meta = await sharp(entry.photo).metadata();
    const scale = Math.min(meta.width ?? 1080, meta.height ?? 1080) / 1080;
    const tells = lab[0] >= PICK_DARK_L && Math.min(info.width, info.height) >= PICK_CONTRAST_MIN_SIDE * scale;
    const contrast = tells ? await logContrast(entry.photo, { x0, y0, x1, y1 }) : null;
    const far = !free && deltaE2000(lab, linearToLabExact(declared), SWATCH_F2_DELTA_E_KL) > SWATCH_F2_GUARDS.measured.maxDeltaE4;
    const streaks = wood && tells && !far ? grainOf(image) : null;
    // OC-34 (R3): an even patch of a board is one light streak of it, so the tint takes the board around it.
    const seen = wood && board && !far ? await readBoard(entry.photo, { x0: x0 + e, y0: y0 + e, x1: x1 - e, y1: y1 - e }, board.on) : null;
    return {
      report: { ...box, code: far ? 'REGION_COLOUR' : 'ACCEPTED', lab: lab1(reading.linear), contrast, ...(seen ? { board: { ...seen.reach, lab: lab1(seen.linear), contrast: seen.contrast } } : {}) },
      linear: reading.linear, ...(seen ? { board: seen.linear } : {}), streaks, given: entry, ...(pile ? { tones: await tonesOf(image) } : {}), ...(mm === null || !tells ? {} : { view: await viewContrast(image.data, image.width, image.height, mm) }),
    };
  } catch {
    return no('REGION_UNREADABLE');
  }
}

interface MaskDoubts { byPhoto: Map<number, PhotoMask>; trusted: ReadonlySet<number> }

/** The share of a region's eroded pixels on its photo's mask, rounded; null without a mask of that photo. */
function onMask(masks: ReadonlyMap<number, PhotoMask>, photo: number, region: { x0: number; y0: number; x1: number; y1: number }): number | null {
  const mask = masks.get(photo);
  if (!mask) return null;
  const x0 = Math.round(region.x0), y0 = Math.round(region.y0), x1 = Math.round(region.x1), y1 = Math.round(region.y1);
  const e = colourRegionErosion({ x0, y0, x1, y1 });
  const share = shareOnMask(mask, { x0: x0 + e, y0: y0 + e, x1: x1 - e, y1: y1 - e });
  return share === null ? null : round(share, 3);
}

/**
 * Which photos' masks may doubt a region (`sc-5f`): those with at least one of the agent's regions on them. A mask of the wrong
 * chair, or one nothing the agent pointed at lies on, has nothing that speaks for it and is not used.
 */
function maskDoubts(input: MaterialPickInput): MaskDoubts | null {
  if (!input.masks || input.masks.length === 0) return null;
  const byPhoto = new Map(input.masks.map((mask) => [mask.photo, mask]));
  const trusted = new Set(input.regions.filter((region) => (onMask(byPhoto, region.index, region.region) ?? 0) >= PICK_ON_MASK_MIN).map((region) => region.index));
  return { byPhoto, trusted };
}

/**
 * Holds a material's accepted regions to the masks. Beside a majority on the product that agrees, one off it is left out (`REGION_OFF_PRODUCT`).
 * When most of them are not on it they are all used as before and the answer is true: a clean mask can miss a part of the product (a bed
 * without its bedding), so the agent is asked and not overruled. Regions of a colour the vendor chose, or of a material asked about
 * already (`believed`), are not held to anything.
 */
function judgeByMask(reads: Read[], doubt: MaskDoubts | null, believed: boolean, declared: readonly number[] | null): boolean {
  if (!doubt) return false;
  const accepted = reads.filter((read) => read.report.code === 'ACCEPTED');
  for (const read of accepted) {
    const share = doubt.trusted.has(read.report.photo) ? onMask(doubt.byPhoto, read.report.photo, read.report) : null;
    if (share !== null) read.report.onMask = share;
  }
  if (believed) return false;
  const off = accepted.filter((read) => read.report.onMask !== undefined && read.report.onMask < PICK_ON_MASK_MIN);
  if (off.length === 0) return false;
  // Left out only by a clear majority: a mask of the wrong chair, or of half the product, can hold the one bad region and none of the good
  // ones. Where fewer than most lie on the product they are all used as before, and the agent is asked.
  if (accepted.length - off.length <= off.length) return true;
  // What is left must be one colour: the median of three may rest on the one left out (batch 1: a patch on the identical chair beside it).
  const rest = accepted.filter((read) => !off.includes(read)).map((read) => read.linear!);
  // One of them under a lamp is no other colour (step 6b); `declared` null: a class without that reading.
  const lit = declared ? withoutVeil(rest, declared).colours.filter((colour) => colour !== null) : rest;
  if (rest.length > 1 && (lit.length < 2 || !combineColourRegions(lit).linear)) return false;
  for (const read of off) read.report.code = 'REGION_OFF_PRODUCT';
  return false;
}

/**
 * Step 6b (B1): the colours of a material's regions with glare veils taken off. When they do not agree, the region with the highest
 * C* / (L* + 16) is the clear one; a lighter region well under its ratio is `k * clear + v * white` (least squares), and
 * `k * clear`, what is left of it without the lamp, takes its place. k >= 1: a face a lamp shines on has no less light than the clear one.
 * Null: no such fit, not used. `veils`: v's share. The clear one is believed only if it is nearer the declared colour, lightness aside, than
 * every region it speaks against: warm shade on a white, or a bounced colour, raises the ratio too.
 * `always` (OC-34 R4, wood): also when they agree: a lamp-lit face near enough to the clear one still pales their mean.
 */
export function withoutVeil(colours: readonly (readonly [number, number, number])[], declared: readonly number[], always = false): { colours: ([number, number, number] | null)[]; veils: (number | null)[] } {
  const same = { colours: colours.map((c) => [...c] as [number, number, number]), veils: colours.map(() => null) };
  const agree = combineColourRegions(colours).code === null;
  if (colours.length < 2 || (!always && agree)) return same;
  const labs = colours.map((c) => linearToLabExact(c));
  const ratio = (lab: readonly number[]): number => chroma(lab) / (lab[0]! + 16);
  let clear = -1;
  labs.forEach((lab, i) => { if (chroma(lab) >= PICK_VEIL_MIN_CHROMA && lab[0]! >= PICK_DARK_L && (clear < 0 || ratio(lab) > ratio(labs[clear]!))) clear = i; });
  if (clear < 0) return same;
  const veiled = labs.map((lab, i) => i !== clear && lab[0] > labs[clear]![0] && ratio(lab) < PICK_VEIL_RATIO * ratio(labs[clear]!));
  // OC-34: when most of them are veiled against one, the one is the odd one (a shaded shelf in a warm bounce, M26), not the wood.
  if (always && veiled.filter(Boolean).length * 2 > colours.length) return same;
  const far = (lab: readonly number[]): number => deltaE2000(lab, linearToLabExact(declared), SWATCH_F2_DELTA_E_KL);
  if (labs.some((lab, i) => veiled[i] && far(lab) <= far(labs[clear]!))) return same;
  const c = colours[clear]!, mean = (c[0] + c[1] + c[2]) / 3;
  const width = c.reduce((sum, v) => sum + (v - mean) ** 2, 0);
  const out: { colours: ([number, number, number] | null)[]; veils: (number | null)[] } = { colours: [], veils: [] };
  for (const [i, colour] of colours.entries()) {
    if (!veiled[i]) { out.colours.push([...colour]); out.veils.push(null); continue; }
    const own = (colour[0] + colour[1] + colour[2]) / 3;
    const k = colour.reduce((sum, v, j) => sum + (v - own) * (c[j]! - mean), 0) / width;
    const v = own - k * mean;
    const residual = Math.sqrt(colour.reduce((sum, x, j) => sum + (x - k * c[j]! - v) ** 2, 0) / 3);
    if (!(k >= 1) || !(v >= 0) || v > PICK_VEIL_MAX_SHARE * own || residual > PICK_VEIL_MAX_RESIDUAL * own) {
      // It agrees with the clear one and no lamp explains the rest: the camera's own white, and a second reading of the same wood.
      if (agree) { out.colours.push([...colour]); out.veils.push(null); continue; }
      out.colours.push(null); out.veils.push(1); continue; }
    out.colours.push(c.map((x) => k * x) as [number, number, number]);
    out.veils.push(round(v / own, 3));
  }
  return out;
}

/** The distance of a material's features from a variant's signature (S2.6). */
export function signatureDistance(slug: string, l: number, c: number, contrast: number | null): number {
  const signature = VARIANT_SIGNATURES[slug];
  if (!signature) return 0;
  const [sl, sc, sk] = signature;
  return Math.abs(l - sl) / 40 + Math.abs(c - sc) / 15 + (contrast !== null && contrast > 0 && sk !== null ? Math.abs(Math.log(contrast / sk)) : 0);
}

/** The plain row of a finish word or a roughness. */
function plainSlug(cls: LibraryClass | null, finishes: readonly FinishWord[], roughness: number): string {
  if (cls === 'laminate') return 'melamine.matt';
  if (cls === 'plastic') return 'plastic.matt';
  if (finishes.includes('gloss') || finishes.includes('polished')) return 'lacquer.gloss';
  if (finishes.includes('satin')) return 'lacquer.satin';
  if (finishes.includes('matt')) return 'lacquer.matt';
  return roughness <= PICK_GLOSS_MAX ? 'lacquer.gloss' : roughness <= PICK_SATIN_MAX ? 'lacquer.satin' : 'lacquer.matt';
}

export interface PickFacts { declaredL: number; roughness: number; lab: readonly number[]; contrast: number | null; coated?: boolean; decor?: boolean;
  /** OC-34: frosted glass and sparse black marble have rows of their own; the colour is one somebody chose. */
  own?: boolean; chosen?: boolean; pearl?: boolean;
  /** OC-44: a warm metal; a glass nothing is seen through. */
  tone?: MetalTone | null; opaque?: boolean }

/** The variant of a family, from the photo's features and the build's own (S2.5, S2.6). `rows`: the pool. Pure. */
export function variantOf(family: MaterialFamily | null, finishes: readonly FinishWord[], facts: PickFacts, rows: readonly LibraryMaterialRow[]): { slug: string | null; reason: PickReason } {
  if (facts.own && family?.class === 'leather') {
    // OC-39: a mottled hide only where a photo shows its mottling; most furniture leather is even, and a tint makes mottles stone (the live chair).
    const slug = facts.pearl ? LEATHER_PEARL : facts.contrast === null || facts.contrast < PICK_EVEN_LEATHER ? LEATHER_EVEN : null;
    if (slug && rows.some((row) => row.slug === slug)) return { slug, reason: 'TEXTURE' };
  }
  const known = rows.filter((row) => !OWN_ROWS.has(row.slug));
  const sparse = rows.some((row) => row.slug === BLACK_FINE);
  // Without the dense row (the owner may retire it) the sparse one is the black marble; before OC-34 there was none.
  if (!facts.own || !sparse) return nearestVariant(family, finishes, facts, known);
  if (!rows.some((row) => row.slug === BLACK_DENSE)) return nearestVariant(family, finishes, facts, [...known, ...rows.filter((row) => row.slug === BLACK_FINE)]);
  const variant = nearestVariant(family, finishes, facts, known);
  // Its colours are drawn, not tinted: a green or brown marble, and a colour somebody chose, need the row that takes a colour.
  const black = facts.lab[0]! <= PICK_BLACK_L && facts.declaredL <= PICK_BLACK_DECLARED_L && chroma(facts.lab) <= PICK_BLACK_CHROMA;
  return variant.slug === BLACK_DENSE && black && !facts.chosen ? { ...variant, slug: BLACK_FINE } : variant;
}
function nearestVariant(family: MaterialFamily | null, finishes: readonly FinishWord[], facts: PickFacts, rows: readonly LibraryMaterialRow[]): { slug: string | null; reason: PickReason } {
  const has = (slug: string): boolean => rows.some((row) => row.slug === slug);
  // OC-34 (R8): what is named keeps its own kind: the nearest reviewed row of its class, else the build's own material; never a coat of paint.
  const kin = (): { slug: string | null; reason: PickReason } => {
    const best = rows.filter((row) => row.class === family?.class && !STRONG_PATTERN.has(row.slug))
      .map((row) => ({ slug: row.slug, d: signatureDistance(row.slug, family?.class === 'stone' ? Math.min(facts.lab[0]!, facts.declaredL) : facts.lab[0]!, chroma(facts.lab), facts.contrast) })).sort((a, b) => a.d - b.d || (a.slug < b.slug ? -1 : 1))[0];
    return best ? { slug: best.slug, reason: 'FAMILY_FALLBACK' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  };
  const plain = (reason: PickReason): { slug: string | null; reason: PickReason } => {
    const slug = plainSlug(family?.class ?? null, finishes, facts.roughness);
    return has(slug) ? { slug, reason } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  };
  if (!family) return plain('PLAIN_UNNAMED');
  if (family.class === 'metal' && facts.tone) {
    // OC-44: a warm metal is the brushed or the polished row of one, in its own colour; without them the grey rows carry the same maps.
    const brushed = facts.tone === 'brass' || finishes.includes('brushed') || (!finishes.includes('polished') && !finishes.includes('gloss') && facts.roughness >= BRUSHED_METAL_MIN);
    const slug = (brushed ? ['metal.brass.brushed', 'metal.steel.brushed'] : ['metal.gold.polished', 'metal.chrome']).find(has);
    return slug ? { slug, reason: 'METAL' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  }
  if (family.class === 'metal') {
    const bare = family.family === 'steel' || family.family === 'iron' || family.family === 'metal';
    if (family.family !== 'powder coat' && bare && facts.declaredL < PICK_DARK_METAL_L) return has('metal.powder-coat') ? { slug: 'metal.powder-coat', reason: 'METAL' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
    const brushed = finishes.includes('brushed') || (!finishes.includes('polished') && !finishes.includes('gloss') && facts.roughness >= BRUSHED_METAL_MIN);
    const slug = family.family === 'gold' ? (brushed ? 'metal.brass.brushed' : 'metal.gold.polished')
      : family.family === 'brass' ? 'metal.brass.brushed' : family.family === 'chrome' ? 'metal.chrome'
        : family.family === 'steel' || family.family === 'metal' ? (brushed ? 'metal.steel.brushed' : 'metal.chrome') : family.uses.length > 0 ? 'metal.powder-coat' : null;
    return slug && has(slug) ? { slug, reason: 'METAL' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  }
  const outright = FINISH_ORDER.filter((finish) => finishes.includes(finish))
    .flatMap((finish) => { const slug = BY_FINISH[family.family]?.[finish]; return slug === BLACK_DENSE ? [slug, BLACK_FINE] : [slug ?? (finish === 'rustic' && family.class === 'wood' && family.family !== 'pine' ? KNOTTY : undefined)]; }).find((slug) => slug !== undefined && has(slug));
  if (family.class === 'glass' && facts.opaque && !finishes.includes('frosted') && !finishes.includes('fluted')) return { ...plain('PLAIN_CLASS'), reason: 'GLASS' };
  if (family.class === 'glass') {
    // OC-34 (R1): frosted glass shows its own white body and not what is behind it. Clear glass is the opposite of it: without its row the build's own glass stays.
    const frosted = finishes.includes('frosted') ? (finishes.includes('fluted') ? 'glass.fluted.frosted' : 'glass.frosted') : null;
    if (facts.own && frosted && has(frosted)) return { slug: frosted, reason: 'GLASS' };
    if (frosted && !outright) return { slug: null, reason: 'NO_LIBRARY_LOOK' };
    const slug = outright ?? (facts.declaredL < PICK_SMOKED_GLASS_L ? 'glass.smoked' : 'glass.clear');
    return has(slug) ? { slug, reason: 'GLASS' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  }
  if (family.class === 'mirror') return has('mirror.silver') ? { slug: 'mirror.silver', reason: 'GLASS' } : { slug: null, reason: 'NO_LIBRARY_LOOK' };
  if (PLAIN_CLASSES.has(family.class)) return plain('PLAIN_CLASS');
  // D5: `wood` alone is often painted, so the photo decides; so does it for a species under a lacquer, whose grain must show. A name
  // that says the grain or the decor has already decided: the one who gave it saw the photo.
  const told = facts.decor === true || finishes.some((finish) => GRAIN_WORDS.has(finish));
  // A stone or a fabric is never physically plain: it keeps its quietest look.
  const quiet = facts.contrast !== null && facts.contrast < PICK_PATTERN_MIN;
  if (family.class === 'wood' && !family.specific && quiet && !told) return plain('PLAIN_MEASURED');
  if (facts.coated && !told && (quiet || facts.contrast === null)) return { slug: has(plainSlug('lacquer', finishes, facts.roughness)) ? plainSlug('lacquer', finishes, facts.roughness) : null, reason: 'PLAIN_MEASURED' };
  if (outright) return { slug: outright, reason: 'TEXTURE' };
  if (family.class === 'fabric' && (family.family === 'woven' || !family.specific)) return facts.own && facts.contrast !== null && facts.contrast >= PICK_COARSE_WEAVE && has('fabric.woven.coarse') ? { slug: 'fabric.woven.coarse', reason: 'TEXTURE' } : has('fabric.woven.fine') ? { slug: 'fabric.woven.fine', reason: 'TEXTURE' } : facts.own ? kin() : plain('NO_LIBRARY_LOOK');
  const all = rows.filter((row) => row.class === family.class && family.uses.includes(row.family));
  // A pattern no region showed is not invented: without a contrast the strongly patterned variants are left out.
  // A straight grain rules them out too, and a veined marble is one of the two with veins.
  const calm = facts.contrast === null || finishes.includes('straight') ? all.filter((row) => !STRONG_PATTERN.has(row.slug))
    : all;
  const veined = family.family === 'marble' && finishes.includes('veined') ? calm.filter((row) => row.tintMode === 'TWO_POINT' || row.slug === BLACK_FINE) : calm;
  const candidates = veined.length > 0 ? veined : calm.length > 0 ? calm : all;
  if (candidates.length === 0) return facts.own ? kin() : plain('NO_LIBRARY_LOOK');
  // Polish reflects the room: a stone is no lighter than the build says (S2.6).
  const l = family.class === 'stone' ? Math.min(facts.lab[0]!, facts.declaredL) : facts.lab[0]!;
  const best = candidates.map((row) => ({ slug: row.slug, d: signatureDistance(row.slug, l, chroma(facts.lab), facts.contrast) })).sort((a, b) => a.d - b.d || (a.slug < b.slug ? -1 : 1))[0]!;
  return { slug: best.slug, reason: family.specific && !candidates.some((row) => row.family === family.family) ? 'FAMILY_FALLBACK' : quiet ? 'QUIET' : 'TEXTURE' };
}

/** Each material's share of the model's surface (world triangles). */
function surfaceShares(doc: Document): Map<string, number> {
  const areas = new Map<string, number>();
  let total = 0;
  for (const node of doc.getRoot().listNodes()) {
    const m = node.getWorldMatrix();
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const array = prim.getAttribute('POSITION')?.getArray();
      const name = prim.getMaterial()?.getName();
      if (!array || !name || prim.getMode() !== Primitive.Mode.TRIANGLES) continue;
      const order = prim.getIndices()?.getArray();
      const count = order ? order.length : array.length / 3;
      const at = (i: number): [number, number, number] => {
        const v = order ? Number(order[i]) : i;
        const x = array[v * 3]!, y = array[v * 3 + 1]!, z = array[v * 3 + 2]!;
        return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
      };
      let area = 0;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = at(i), b = at(i + 1), c = at(i + 2);
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
      }
      areas.set(name, (areas.get(name) ?? 0) + area);
      total += area;
    }
  }
  return new Map([...areas].map(([name, area]) => [name, total > 0 ? area / total : 0]));
}

/** The picks of every named material of a build (S2.3 to S2.7). */
export async function pickMaterials(input: MaterialPickInput): Promise<MaterialPickOutput> {
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(input.glb);
  const shares = surfaceShares(doc);
  const picks: MaterialPick[] = [];
  const seen = new Set<string>();
  const doubt = maskDoubts(input);
  // The board, like the box, is held to a mask that has the agent's regions on it, unless he was asked and stood by them.
  const boardOf = (photo: number, name: string): { on?: (strip: Reach) => boolean } => {
    const mask = doubt?.trusted.has(photo) && !input.believed?.includes(name) ? doubt.byPhoto.get(photo) : undefined;
    return mask ? { on: (strip) => (shareOnMask(mask, strip) ?? 0) >= PICK_ON_MASK_MIN } : {};
  };
  const parts = woodPartsOf(doc, new Set(doc.getRoot().listMaterials().map((material) => material.getName()).filter((name) => name !== '')));
  const patterned = input.boards === true ? patternedMaterials(doc, input, shares) : new Set<string>();
  const opaque = input.boards === true ? opaqueGlass(doc, input) : new Set<string>();
  for (const material of doc.getRoot().listMaterials()) {
    const name = material.getName();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const factor = material.getBaseColorFactor();
    const declared: [number, number, number] = [factor[0], factor[1], factor[2]];
    const now = { linear: declared, roughness: material.getRoughnessFactor() };
    const users = doc.getRoot().listNodes().filter((node) => node.getMesh()?.listPrimitives().some((prim) => prim.getMaterial() === material)).map((node) => node.getName());
    const pinned = users.length > 0 && users.every((user) => input.pins?.some((pin) => pin.material === name && pin.parts.includes(user)));
    const chosen = input.chosen?.includes(name) === true;
    const pinnedAnywhere = input.pins?.some((pin) => pin.material === name) === true;
    const settled = pinned || chosen ? { settled: true as const } : {};
    const kept = input.kept?.find((pick) => pick.material === name);
    if (kept) { picks.push({ ...repainted(kept, now, chosen, input.rows, input.boards === true, pinnedAnywhere), kept: true, area: round(shares.get(name) ?? 0), ...settled }); continue; }
    const answer = input.answers?.[name];
    const glassy = looksGlassy(factor[3] ?? 1, material.getRoughnessFactor());
    const said = namedMaterial(name, answer, glassy, input.boards === true);
    const metallic = material.getMetallicFactor() >= NAMELESS_METALLIC;
    const read0 = said.family ?? (metallic ? METAL_FAMILY : null);
    const free = pinned || chosen;
    const metalOf = (measured: readonly number[] | null) => (input.boards === true ? metalReading(name, answer, read0, { declared, metallic: material.getMetallicFactor(), measured, chosen: free }) : null);
    // OC-44: a metallic paint in a metal's colour is read as that metal from here on; the photos have their say below.
    const family = metalOf(null)?.family ?? read0;
    const named = said.by === 'none' && metallic ? 'metallic' as const : said.by;
    const finishes = said.finishes;
    const given = input.regions.filter((region) => region.material === name);
    const reads: Read[] = [];
    for (const [i, region] of given.entries()) {
      if (i >= COLOUR_REGION_MAX) {
        reads.push({ report: { photo: region.index, x0: region.region.x0, y0: region.region.y0, x1: region.region.x1, y1: region.region.y1, code: 'REGION_EXTRA', lab: null, contrast: null }, linear: null });
        continue;
      }
      reads.push(await readRegion(region, declared, free, family?.class === 'stone', family?.class === 'wood', input.boards === true && boardOf(region.index, name), input.boards === true && family?.family === 'velvet',
        input.boards === true && family?.class === 'fabric' && family.family !== 'velvet' ? input.mmPerPx?.[region.index] ?? null : null));
    }
    const noVeil = NO_VEIL_CLASSES.has(family?.class ?? 'other');
    const offProduct = judgeByMask(reads, doubt, free || input.believed?.includes(name) === true, noVeil ? null : declared);
    const used = reads.filter((read) => read.report.code === 'ACCEPTED');
    // Step 6b (B1): glare taken off before the regions are combined; not for a colour somebody chose.
    const wood = family?.class === 'wood', board = wood && input.boards === true;
    const read = used.map((one) => one.board ?? one.linear!);
    // OC-34 (R9): the light side of a brushed pile is no lamp's glare and no part of a mean: the darker tone is the cloth's.
    const pile = input.boards === true && !free && family?.family === 'velvet' && read.length > 0 ? pileOf(used) : null;
    const lit = free || noVeil || pile ? null : withoutVeil(read, declared, board);
    lit?.veils.forEach((veil, i) => { if (veil !== null) used[i]!.report.veil = veil; });
    const evenly = input.boards === true && !free && family?.class === 'fabric' && !pile && read.length > 1 && combineColourRegions(read).code !== null ? [lightestCloth(read)]
      // OC-35: a coloured leather too, where no lamp's veil was found on it; a grey or black one shows the room, and lighter is no truer there.
      : input.boards === true && lit && family?.class === 'leather' && read.length > 1 && lit.veils.every((veil) => veil === null) && read.every((one) => chroma(linearToLabExact(one)) >= PICK_VEIL_MIN_CHROMA) && combineColourRegions(read).code !== null ? [lightestCloth(read)] : null;
    const own = pile ? [pile.dark] : evenly ? evenly : lit ? lit.colours.filter((colour) => colour !== null) : read;
    // Once the veils are off, what still sets the regions apart is shade, and shade only darkens: the lightest is the material in the light
    // (for wood also when they agree, OC-34 R4: their mean would hang on which side of the agreement limit they fall).
    const lightest = [...own].sort((a, b) => linearToLabExact(b)[0] - linearToLabExact(a)[0])[0];
    const colours = lit?.veils.some((veil) => veil !== null) && lightest && (board || combineColourRegions(own).code !== null) ? [lightest] : own;
    // White light over a surface also flattens its pattern: a veiled region has no say in the contrast.
    const contrastBy = (of: (report: PickRegionReport) => number | null): number | null => {
      const values = used.flatMap(({ report }) => { const v = of(report); return v !== null && report.veil === undefined ? [Math.max(CONTRAST_LEAST, v)] : []; });
      return values.length > 0 ? round(Math.exp(values.reduce((sum, v) => sum + Math.log(v), 0) / values.length)) : null;
    };
    const contrast = contrastBy((report) => report.contrast);
    // OC-34 (R3): the variant goes by the box, as its signatures do; the tint's contrast is the board's. A box that tells nothing keeps its say.
    const tintContrast = contrastBy((report) => (report.contrast === null ? null : report.board?.contrast ?? report.contrast));
    const combined = combineColourRegions(colours);
    const declaredLab = linearToLabExact(declared);
    // A colour the vendor or this round's revision chose is the material's colour, whatever the old photos show.
    const seenColour = free ? declared : combined.linear ?? colours[0] ?? declared;
    const measured = free ? null : combined.linear ?? colours[0] ?? null;
    const tone = metalOf(measured)?.tone ?? null;
    const paned = opaque.has(name);
    const variant = variantOf(family, finishes, { declaredL: declaredLab[0], roughness: material.getRoughnessFactor(), lab: linearToLabExact(seenColour), contrast, coated: said.coated === true, decor: said.decor === true, own: input.boards === true, chosen: free || pinnedAnywhere, pearl: isPearly(name, answer), tone, opaque: paned }, input.rows);
    const row = input.rows.find((candidate) => candidate.slug === variant.slug);
    const grain = wood && row?.params.grainRule === 'LONG_AXIS' ? grainOfMaterial(used, parts.get(name) ?? [], name, answer) : null;
    // OC-34 (R7): both reviewed leathers are mottled hides; most furniture leather is even, and its photo says so.
    // OC-34 (R13): what is left of a cloth's pattern across a room, the regions' mean.
    const burnt = inSun(read);
    const views = used.flatMap((one, i) => (one.view !== undefined && one.view !== null && one.report.veil === undefined && !burnt[i] ? [Math.log(Math.max(CONTRAST_LEAST, one.view))] : []));
    const view = views.length > 0 ? { view: round(Math.exp(views.reduce((sum, v) => sum + v, 0) / views.length)) } : {};
    const calm = input.boards === true && (family?.class === 'leather' || (family?.class === 'fabric' && (row?.contrast ?? 0) >= PICK_LOUD_CLOTH)) && tintContrast !== null ? { calm: true as const } : {};
    const area = round(shares.get(name) ?? 0);
    const kind: PatternKind | null = family?.class === 'leather' ? 'leather' : family?.class !== 'fabric' ? null : family.family === 'velvet' ? 'pile' : 'woven';
    // OC-39: the drawn grain needs no photo, so neither the limit nor a small area (a stripe, a piping) keeps a hide's mottles.
    const even = kind === 'leather' && unmottled(row?.slug, contrast);
    const pattern = input.boards !== true || !kind || row?.tintMode !== 'GAIN' ? {} : area < PICK_MIN_AREA ? (even ? { pattern: EVEN_GRAIN } : {}) : !patterned.has(name) ? (even ? { pattern: EVEN_GRAIN } : { patternOff: 'LIMIT' as const })
      : await patternOfMaterial(used, kind, input, (photo) => boardOf(photo, name).on, even);
    const reference: PickReference = free ? { origin: 'revised', linear: declared, photoContrast: tintContrast }
      : referenceOfPick(colours, combined, declared, row, family?.class ?? 'other', tintContrast, family?.family ?? null, finishes.includes('dark'));
    // Without a region a gold or a brass keeps its row's colour, as before.
    if (tone && (free || measured || (tone !== 'gold' && tone !== 'brass'))) reference.metal = free ? declared : metalColour(tone, measured ? reference.linear : declared, colours, declared);
    // Polish mirrors the room, and the finish mirrors it again: a dark pane is as dark as its darkest reading, or as the build says.
    if (paned && !free && declaredLab[0] < PICK_SMOKED_GLASS_L) reference.linear = [declared, ...colours].sort((a, b) => linearToLabExact(a)[0] - linearToLabExact(b)[0])[0]!;
    picks.push({
      material: name, family: family?.family ?? null, class: family?.class ?? null, named, finishes, slug: variant.slug, revision: row?.revision ?? null, reason: variant.reason,
      reference: { ...reference, ...calm, ...view, ...(pile ? { pile: pile.light } : {}) }, declared: now, ...(answer ? { answer } : {}), ...settled, ...(paned ? { opaque: true as const } : {}), regions: reads.map((read) => read.report),
      features: { lab: lab1(seenColour), contrast }, area, ...(offProduct ? { offProduct: true as const } : {}), ...(grain ? { grain } : {}), ...pattern,
    });
  }
  if (input.boards === true && input.said) heedWords(picks, input.said);
  for (const { kept, reference } of picks) if (!kept && reference.pile) reference.pile = evenPile(reference.linear, reference.pile);
  return { picks };
}

/** OC-44: the glasses nothing is seen through, by name: said so, or a dark pane with no tint in its name on a solid body (`glass-backing.ts`). A pane the build made see-through stays it. */
function opaqueGlass(doc: Document, input: MaterialPickInput): Set<string> {
  const materials = doc.getRoot().listMaterials().map((material) => {
    const name = material.getName(), answer = input.answers?.[name], factor = material.getBaseColorFactor(), open = (factor[3] ?? 1) < 1;
    const named = namedMaterial(name, answer, looksGlassy(factor[3] ?? 1, material.getRoughnessFactor()), true), glass = named.family?.class === 'glass';
    // The answer goes before the name: `opaque_glass`, answered `clear glass`, is clear.
    const texts = [answer, name].filter((text): text is string => text !== undefined), said = texts.find((text) => saysOpaque(text) || saysClear(text));
    const opaque = glass && !open && said !== undefined && saysOpaque(said);
    // `smoked glass` and `bronze glass` are tints one sees through; `black glass gold frame` is not one.
    const tinted = named.finishes.includes('smoked') || texts.some((text) => toneBefore(wordsOfName(text), GLASS_WORDS));
    return { material, name, opaque, asked: glass && !open && said === undefined && !tinted && linearToLabExact(factor)[0] < PICK_SMOKED_GLASS_L, solid: !glass && !open && !texts.some((text) => isSeeThroughName(text)) };
  });
  const asked = new Set(materials.filter((one) => one.asked).map((one) => one.material)), solid = new Set(materials.filter((one) => one.solid).map((one) => one.material));
  const backed = asked.size === 0 ? new Set() : backedGlass(doc, asked, (other) => solid.has(other));
  return new Set(materials.filter((one) => one.opaque || backed.has(one.material)).map((one) => one.name));
}

/** OC-35: the cloths and leathers whose pattern is looked for: the largest, as many as the ones a revision keeps leave room for. */
function patternedMaterials(doc: Document, input: MaterialPickInput, shares: ReadonlyMap<string, number>): Set<string> {
  const kept = new Set(input.kept?.map((pick) => pick.material)), room = PICK_PATTERNS_MAX - (input.kept ?? []).filter((pick) => pick.pattern && !('even' in pick.pattern)).length;
  const names = [...new Set(doc.getRoot().listMaterials().filter((material) => {
    const cls = namedMaterial(material.getName(), input.answers?.[material.getName()], looksGlassy(material.getBaseColorFactor()[3] ?? 1, material.getRoughnessFactor()), true).family?.class;
    return (cls === 'fabric' || cls === 'leather') && !kept.has(material.getName());
  }).map((material) => material.getName()))];
  return new Set(names.sort((a, b) => (shares.get(b) ?? 0) - (shares.get(a) ?? 0) || (a < b ? -1 : 1)).slice(0, Math.max(0, room)));
}

/** OC-35: the light tone of a pile held to `PICK_PILE_LIGHT_L` over the dark one. */
function evenPile(dark: readonly number[], light: [number, number, number]): [number, number, number] {
  const most = linearToLabExact(dark)[0] + PICK_PILE_LIGHT_L, lab = linearToLabExact(light);
  return lab[0] <= most ? light : labToLinear([most, lab[1], lab[2]]);
}

/** OC-35: the best place to take a material's pattern from, of the boxes its colour was read on. `even`: a leather whose photos show no mottling. */
async function patternOfMaterial(used: readonly Read[], kind: PatternKind, input: MaterialPickInput, onOf: (photo: number) => ((box: Reach) => boolean) | undefined, even: boolean): Promise<Pick<MaterialPick, 'pattern' | 'patternOff'>> {
  let best: { at: PickPattern; score: number } | null = null, off: PatternOff = 'NO_BOX';
  for (const { given } of used) {
    if (!given?.photo) continue;
    const on = onOf(given.index), mm = input.uneven?.includes(given.index) ? null : input.mmPerPx?.[given.index] ?? null;
    const found = await findPattern({ photo: given.photo, index: given.index, mm, kind, box: given.region, ...(on ? { on } : {}) }).catch(() => ({ off: 'FAILED' as const }));
    // A photo that was near enough and shows nothing says more than one that was too far.
    if ('off' in found) { if (off === 'NO_BOX' || found.off === 'WEAK') off = found.off; } else if (!best || found.score > best.score) best = { at: { ...found.at, kind }, score: found.score };
  }
  if (best) return { pattern: best.at };
  // OC-39: whatever kept a photo from showing it, an even leather's own row has creases a product's has not: the drawn grain.
  return kind === 'leather' && even ? { pattern: EVEN_GRAIN } : { patternOff: off };
}

/**
 * OC-34 (R12): the reading of a cloth whose regions disagree: halfway, in light, between the middle one and the lightest. Cloth is
 * matt: a lighter reading is more light and no mirror image, and shade only darkens, so the truth lies above the middle; but a camera
 * overexposes too. One in direct sun is burnt out and is left aside. The hue is the middle one of all, for their light: a window's white
 * or a floor's warm bounce colours one of them.
 */
function lightestCloth(read: readonly [number, number, number][]): [number, number, number] {
  const sun = inSun(read);
  const lit = read.filter((_linear, i) => !sun[i]).map((linear) => ({ linear, l: linearToLabExact(linear)[0] })).sort((a, b) => a.l - b.l);
  const low = lit[(lit.length - 1) >> 1]!, high = lit[lit.length >> 1]!, lightest = lit.at(-1)!;
  const l = linearToLabExact([0, 1, 2].map((c) => (low.linear[c]! + high.linear[c]!) / 4 + lightest.linear[c]! / 2))[0];
  // a* and b* grow with the light, about as L* + 16 does.
  const hue = (c: 1 | 2): number => {
    const all = lit.map((tone) => { const lab = linearToLabExact(tone.linear); return lab[c] / (lab[0] + 16); }).sort((x, y) => x - y);
    return (all[(all.length - 1) >> 1]! + all[all.length >> 1]!) / 2 * (l + 16);
  };
  return labToLinear([l, hue(1), hue(2)]);
}

/** OC-34 (R12): which readings lie `PICK_SUN_L` over their middle: in direct sun. */
function inSun(read: readonly (readonly number[])[]): boolean[] {
  const ls = read.map((linear) => linearToLabExact(linear)[0]), sorted = [...ls].sort((a, b) => a - b);
  const middle = (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2;
  return ls.map((l) => l > middle + PICK_SUN_L);
}

/** The mean of the darkest and of the lightest fifth of a region, read small so that threads and noise are no tones. */
async function tonesOf(image: { data: Uint8Array; width: number; height: number }): Promise<Tones> {
  const { data, info } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).resize({ width: 48, height: 48, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const pixels = Array.from({ length: info.width * info.height }, (_v, p) => [0, 1, 2].map((c) => SRGB8_TO_LINEAR[data[p * 3 + c]!]!) as [number, number, number])
    .sort((a, b) => (a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722) - (b[0] * 0.2126 + b[1] * 0.7152 + b[2] * 0.0722));
  const fifth = Math.max(1, Math.round(pixels.length / 5));
  const mean = (of: readonly [number, number, number][]): [number, number, number] => [0, 1, 2].map((c) => of.reduce((sum, rgb) => sum + rgb[c]!, 0) / of.length) as [number, number, number];
  return { dark: mean(pixels.slice(0, fifth)), light: mean(pixels.slice(-fifth)) };
}

/** OC-34 (R9): a velvet's dark and light tone: the dark strokes of its darkest region that is not in the shade, the light ones of its lightest. */
function pileOf(used: readonly Read[]): Tones | null {
  const reads = used.filter((read) => read.tones !== undefined).map((read) => ({ tones: read.tones!, l: linearToLabExact(read.linear!)[0] })).sort((a, b) => a.l - b.l);
  if (reads.length === 0) return null;
  const middle = (reads[(reads.length - 1) >> 1]!.l + reads[reads.length >> 1]!.l) / 2;
  // OC-35: one box in a bright place and one in a dark one must give one tone: the middle of their dark strokes.
  const darks = reads.filter((read) => read.l >= middle - PICK_PILE_SHADE_L).map((read) => read.tones.dark).sort((a, b) => linearToLabExact(a)[0] - linearToLabExact(b)[0]);
  const low = darks[(darks.length - 1) >> 1] ?? reads[0]!.tones.dark, high = darks[darks.length >> 1] ?? low;
  return { dark: [0, 1, 2].map((c) => (low[c]! + high[c]!) / 2) as [number, number, number], light: reads.at(-1)!.tones.light };
}

/** Classes whose colour is a paint or a dye; a wood, a metal, a glass or a stone has its own. */
const WORDED: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['fabric', 'leather', 'lacquer', 'laminate', 'plastic', 'weave', 'rug']);
/**
 * OC-34 (R14): holds the tint's target to the colour words of the vendor's hint: the largest material of the class he names, else the largest
 * of the model. Nothing when that one is kept, has a colour somebody chose, is no dyed thing, or is said two colours.
 */
function heedWords(picks: MaterialPick[], said: readonly SaidColour[]): void {
  const bySize = [...picks].sort((a, b) => b.area - a.area);
  const aims = said.map((colour) => ({ colour, pick: colour.class === null ? bySize[0] : bySize.find((one) => one.class === colour.class) }));
  for (const { colour, pick } of aims) {
    if (!pick || pick.kept || pick.settled || pick.class === null || !WORDED.has(pick.class) || aims.filter((aim) => aim.pick === pick).length > 1) continue;
    const was = pick.reference.linear, now = within(was, colour);
    // The light side of a pile keeps its distance from the dark one.
    if (pick.reference.pile) { const from = linearToLabExact(was), to = linearToLabExact(now), light = linearToLabExact(pick.reference.pile); pick.reference.pile = labToLinear(light.map((v, i) => v + to[i]! - from[i]!)); }
    pick.reference.linear = now;
    pick.reference.said = true;
  }
}

/** Step 6b (B2): which way a wood's grain runs: its streaks in the photos where the face is known, else what the agent said of it. */
function grainOfMaterial(used: readonly Read[], parts: readonly WoodPart[], name: string, answer: string | undefined): GrainPick | null {
  const readings = used.flatMap((read) => {
    // A region found to be something else (`veil` 1) has no say in the grain either.
    if (!read.streaks || read.streaks.angle === null || read.report.veil === 1) return [];
    read.report.streaks = read.streaks.angle;
    const facing = facingOfRegion(parts, read.given?.part);
    if (!facing) return [];
    read.report.facing = facing;
    const direction = directionOnFacing(facing, { angle: read.streaks.angle, coherence: read.streaks.coherence }, read.given?.front === true);
    return direction ? [direction] : [];
  });
  return settleGrain(readings, { ...saidDirection(name), ...(answer ? saidDirection(answer) : {}) });
}

/**
 * A base's pick on a revision's build. Unchanged colour and gloss: as it was. A colour the build now declares otherwise (however the
 * vendor asked for it) or that this round chose is the tint's target from here on; a wood, fabric or weave keeps its texture
 * under it, and a material whose look goes by its colour or gloss (stone, leather, lacquer, metal, glass) is picked again.
 */
function repainted(kept: MaterialPick, now: MaterialPick['declared'], chosen: boolean, rows: readonly LibraryMaterialRow[], own: boolean, pinned: boolean): MaterialPick {
  const next = recolouredPick(kept, now, chosen, rows, own, pinned);
  // OC-39: and one whose hide no photo showed mottled gets the drawn grain it would get now.
  if (!own || next.class !== 'leather' || next.pattern || !unmottled(next.slug, next.features.contrast) || rows.find((row) => row.slug === next.slug)?.tintMode !== 'GAIN') return next;
  const { patternOff: _off, ...rest } = next;
  return { ...rest, pattern: EVEN_GRAIN };
}

const EVEN_GRAIN: PickPattern = { v: 1, kind: 'leather', even: true };
/** OC-39: a leather no photo shows mottled. */
const unmottled = (slug: string | null | undefined, contrast: number | null): boolean => slug === LEATHER_PEARL || contrast === null || contrast < PICK_EVEN_LEATHER;

function recolouredPick(kept: MaterialPick, now: MaterialPick['declared'], chosen: boolean, rows: readonly LibraryMaterialRow[], own: boolean, pinned: boolean): MaterialPick {
  // OC-39: a pick made before the declared colour stood in for a missing region is mended by any later round.
  const recoloured = chosen || deltaE2000(linearToLabExact(kept.declared.linear), linearToLabExact(now.linear)) > REPAINT_DELTA_E
    || (kept.reference.origin === 'NO_REGION' && (DYED_CLASSES.has(kept.class ?? 'other') || farFrom(now.linear, kept.reference.linear)));
  const reglossed = Math.abs(kept.declared.roughness - now.roughness) > REPAINT_ROUGHNESS;
  // Its colours are drawn: a colour pinned since then needs the row that takes one.
  const stuck = own && pinned && kept.slug === BLACK_FINE;
  if (!recoloured && !reglossed && !stuck) return kept;
  const next: MaterialPick = { ...kept, declared: now, ...(recoloured ? { reference: { origin: 'revised', linear: now.linear, photoContrast: kept.reference.photoContrast, ...(kept.reference.calm ? { calm: true as const } : {}), ...(kept.reference.view ? { view: kept.reference.view } : {}) } } : {}) };
  if (kept.class === 'wood' || kept.class === 'fabric' || kept.class === 'weave') return next;
  const named = namedMaterial(kept.material, kept.answer, true, own);
  const read = named.family ?? (kept.named === 'metallic' ? METAL_FAMILY : null);
  const byColour = recoloured || kept.reference.origin === 'revised';
  // A paint that was read as a metal is one still: its metallic factor is not kept.
  // A new gloss alone does not re-read a pick made before OC-44: it would get a warm row without a colour of its own.
  const ours = recoloured || kept.reference.metal !== undefined;
  const metal = own && ours ? metalReading(kept.material, kept.answer, read, { declared: now.linear, metallic: kept.class === 'metal' ? 1 : 0, measured: byColour ? null : next.reference.linear, chosen: byColour }) : null;
  // Nor does it change which metal, or which of glass and mirror, the pick was read as.
  const stays = own && !recoloured && (kept.class === 'metal' || kept.class === 'glass') ? familyOfWord(kept.family ?? '') : null;
  const family = metal?.family ?? stays ?? read;
  // OC-34: a new gloss is no new stone and no new hide.
  if (own && !recoloured && !stuck && (kept.class === 'stone' || kept.class === 'leather') && rows.some((candidate) => candidate.slug === kept.slug)) return next;
  const lab = linearToLabExact(next.reference.linear);
  const variant = variantOf(family, named.finishes, { declaredL: linearToLabExact(now.linear)[0], roughness: now.roughness, lab, contrast: kept.features.contrast, own, chosen: recoloured || pinned || kept.reference.origin === 'revised', pearl: isPearly(kept.material, kept.answer), tone: metal?.tone ?? null, opaque: kept.opaque === true }, rows);
  const row = rows.find((candidate) => candidate.slug === variant.slug);
  if (recoloured && metal?.tone) next.reference.metal = [...now.linear];
  return row ? { ...next, slug: row.slug, revision: row.revision, reason: variant.reason } : next;
}

/** The tint's target (S2.7). */
function referenceOfPick(
  colours: readonly [number, number, number][], combined: ReturnType<typeof combineColourRegions>, declared: [number, number, number], row: LibraryMaterialRow | undefined, cls: LibraryClass, contrast: number | null, family: string | null, dark: boolean,
): PickReference {
  // A flat finish of any class is a coat of paint: its colour is the build's or the photo's, never the row's default.
  const dyed = row?.params.takesColour === true || DYED_CLASSES.has(cls);
  if (combined.linear) return { origin: 'measured', linear: combined.linear, photoContrast: contrast, ...(combined.code ? { spread: combined.code } : {}) };
  if (colours.length === 2) {
    const aim = linearToLabExact(dyed || !row ? declared : row.params.defaultLinear)[0];
    const nearer = [...colours].sort((a, b) => Math.abs(linearToLabExact(a)[0] - aim) - Math.abs(linearToLabExact(b)[0] - aim))[0]!;
    return { origin: 'measured', linear: nearer, photoContrast: contrast, spread: 'REGION_SPREAD_PAIR' };
  }
  // The knotty board standing in for another wood, or a dark one, has its knots and not its colour.
  const borrowed = row?.slug === KNOTTY && (family !== row.family || dark);
  return dyed || !row || borrowed || farFrom(declared, row.params.defaultLinear) ? { origin: 'NO_REGION_DECLARED', linear: declared, photoContrast: null } : { origin: 'NO_REGION', linear: [...row.params.defaultLinear], photoContrast: null };
}

/** Stored picks (a work's, a draft's) read back into closed shapes; an entry that does not read is left out. At most 64. */
export function materialPicksOf(value: unknown): MaterialPick[] {
  const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const triple = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  const orNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (!Array.isArray(value)) return [];
  return value.slice(0, 64).flatMap((raw): MaterialPick[] => {
    if (!record(raw) || typeof raw.material !== 'string' || raw.material.length < 1 || raw.material.length > 64 || !record(raw.reference) || !triple(raw.reference.linear)
      || !record(raw.declared) || !triple(raw.declared.linear) || typeof raw.declared.roughness !== 'number') return [];
    const { origin, spread } = raw.reference;
    if (origin !== 'measured' && origin !== 'revised' && origin !== 'NO_REGION' && origin !== 'NO_REGION_DECLARED') return [];
    const slug = typeof raw.slug === 'string' && /^[a-z0-9][a-z0-9.-]{0,79}$/.test(raw.slug) && Number.isInteger(raw.revision) ? raw.slug : null;
    const features = record(raw.features) && triple(raw.features.lab) ? { lab: raw.features.lab, contrast: orNull(raw.features.contrast) } : { lab: [0, 0, 0] as [number, number, number], contrast: null };
    const grain = grainPickOf(raw.grain), pattern = pickPatternOf(raw.pattern);
    return [{
      material: raw.material, family: typeof raw.family === 'string' ? raw.family.slice(0, 32) : null,
      class: (LIBRARY_CLASSES as readonly unknown[]).includes(raw.class) ? raw.class as LibraryClass : null,
      named: raw.named === 'answer' || raw.named === 'name' || raw.named === 'metallic' ? raw.named : 'none', finishes: [], slug, revision: slug ? raw.revision as number : null,
      reason: typeof raw.reason === 'string' ? raw.reason as PickReason : 'NO_LIBRARY_LOOK',
      reference: { origin, linear: raw.reference.linear, photoContrast: orNull(raw.reference.photoContrast), ...(raw.reference.calm === true ? { calm: true as const } : {}), ...(orNull(raw.reference.view) !== null ? { view: raw.reference.view as number } : {}), ...(triple(raw.reference.pile) ? { pile: raw.reference.pile } : {}), ...(triple(raw.reference.metal) ? { metal: raw.reference.metal } : {}), ...(raw.reference.said === true ? { said: true as const } : {}), ...(spread === 'REGION_SPREAD_PAIR' || spread === 'REGION_SPREAD' ? { spread } : {}) },
      declared: { linear: raw.declared.linear, roughness: raw.declared.roughness }, ...(typeof raw.answer === 'string' ? { answer: raw.answer.slice(0, ANSWER_MAX) } : {}),
      regions: Array.isArray(raw.regions) ? (raw.regions.filter(record).slice(0, 8) as unknown as PickRegionReport[]) : [], features, area: orNull(raw.area) ?? 0, ...(grain ? { grain } : {}), ...(pattern ? { pattern } : (PATTERN_OFF as readonly unknown[]).includes(raw.patternOff) ? { patternOff: raw.patternOff as PatternOff } : {}), ...(raw.kept === true ? { kept: true as const } : {}), ...(raw.opaque === true ? { opaque: true as const } : {}),
    }];
  });
}

/** Classes that need no colour region: their look is the library's own, not the photo's. */
const NO_REGION_CLASSES: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['metal', 'glass', 'mirror']);
/** The least share of the surface for which a missing region is worth a line. */
export const PICK_MIN_AREA = 0.03;
/** OC-33 (`sc-5g`): missing regions over this share of the surface are asked for by themselves (the smoke's M19: a top of 28 % in a default colour). */
export const PICK_ASK_AREA = 0.15;

/**
 * What the agent could still say about a build's materials (S2.8): those that need a colour region and have none, and those whose
 * name says nothing. `alone`: worth a refusal of its own: not one material that needs a region has one. Never about a material
 * whose colour the vendor set or that a revision keeps. OC-33 (`sc-5g`, `bigArea`): also alone when those without a region cover this
 * share of the surface. `offProduct` (`sc-5f`): those with half or more of their regions off the product's mask.
 */
export function materialQuestions(picks: readonly MaterialPick[], bigArea = Number.POSITIVE_INFINITY): { regions: MaterialPick[]; families: MaterialPick[]; alone: boolean; offProduct: MaterialPick[] } {
  const open = picks.filter((pick) => !pick.kept && !pick.settled && pick.area >= PICK_MIN_AREA);
  const need = open.filter((pick) => pick.class === null || !NO_REGION_CLASSES.has(pick.class));
  const regions = need.filter((pick) => pick.reference.origin !== 'measured');
  // OC-34 (R8): a large material whose name says nothing would be painted in silence: also worth a question of its own.
  const unnamed = open.filter((pick) => pick.named === 'none'), share = (of: readonly MaterialPick[]): number => of.reduce((sum, pick) => sum + pick.area, 0);
  return { regions, families: unnamed, alone: need.length > 0 && (regions.length === need.length || share(regions) >= bigArea) || share(unnamed) >= bigArea, offProduct: need.filter((pick) => pick.offProduct === true) };
}
