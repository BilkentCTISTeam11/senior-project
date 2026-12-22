/**
 * OC-21 B (prompt version `sc-3`): exact colours the vendor gives. A hex colour (`#CDB696`) in the product's name, its
 * category, the run's material hint or a revision sentence is a demand: the named part's material must have that colour.
 *
 *  - `colourDemandsOf` reads the demands out of the vendor's words: the hex, the part word near it (Turkish or English:
 *    "ayak" is the legs) and a metallic finish named with it (gold, champagne, brass, bronze, chrome).
 *  - `colourFailures` is the finish-time gate: every demanded part's material within `COLOUR_MAX_DELTA_E` (CIEDE2000) of
 *    the hex, and metallic for a metallic finish.
 *  - `colourPins` is what FINISH sets on the version's GLB whatever the agent did (the gate is bounded; a forced finish
 *    skips it): the material's colour, and the metallic preset's metallic and roughness.
 *
 * The vendor's words are data: only a hex, a part word of a closed list and a finish word of a closed list are kept.
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { nameTokens } from './agent-gates';
import { deltaE2000, linearToSrgb255, srgbToLab } from './swatch-tile';

/** The largest CIEDE2000 between a demanded hex and the material's declared colour. */
export const COLOUR_MAX_DELTA_E = 3;
export const COLOUR_MAX_DEMANDS = 4;

export const METAL_FINISHES = ['champagne', 'gold', 'brass', 'bronze', 'chrome'] as const;
export type MetalFinish = (typeof METAL_FINISHES)[number];
/** The metallic presets (glTF metallic-roughness). Champagne gold and brass are brushed, chrome is a mirror. */
export const METAL_PRESETS: Readonly<Record<MetalFinish, { metallic: number; roughness: number }>> = {
  champagne: { metallic: 1, roughness: 0.35 },
  gold: { metallic: 1, roughness: 0.25 },
  brass: { metallic: 1, roughness: 0.35 },
  bronze: { metallic: 1, roughness: 0.4 },
  chrome: { metallic: 1, roughness: 0.08 },
};

/** The parts a vendor names, by the folded (ASCII) start of the word, and the English words a build's part may carry. */
const PART_WORDS: readonly { stems: readonly string[]; part: string; names: readonly string[] }[] = [
  { stems: ['ayak', 'ayag', 'leg', 'feet', 'foot'], part: 'legs', names: ['leg', 'foot', 'feet'] },
  { stems: ['tabla', 'top', 'tabletop', 'desktop'], part: 'top', names: ['top', 'tabletop', 'desktop', 'worktop', 'board'] },
  { stems: ['etek', 'apron', 'skirt'], part: 'apron', names: ['apron', 'skirt'] },
  { stems: ['govde', 'kasa', 'body', 'carcass', 'cabinet'], part: 'body', names: ['body', 'carcass', 'cabinet', 'side', 'panel'] },
  { stems: ['kapak', 'door', 'lid'], part: 'doors', names: ['door', 'lid'] },
  { stems: ['cekmece', 'drawer'], part: 'drawers', names: ['drawer'] },
  { stems: ['sirt', 'arkalik', 'backrest', 'back'], part: 'back', names: ['back', 'backrest'] },
  { stems: ['oturak', 'oturma', 'minder', 'seat', 'cushion'], part: 'seat', names: ['seat', 'cushion'] },
  { stems: ['kolcak', 'armrest', 'arm'], part: 'arms', names: ['arm', 'armrest'] },
  { stems: ['raf', 'shelf', 'shelves'], part: 'shelves', names: ['shelf', 'shelve'] },
  { stems: ['kulp', 'handle', 'knob'], part: 'handles', names: ['handle', 'knob', 'pull'] },
  { stems: ['cerceve', 'frame'], part: 'frame', names: ['frame'] },
  { stems: ['baza', 'kaide', 'base', 'pedestal', 'plinth', 'column'], part: 'base', names: ['base', 'pedestal', 'plinth', 'column', 'shaft', 'foot'] },
];
const METAL_WORDS: readonly { stems: readonly string[]; finish: MetalFinish }[] = [
  { stems: ['champagne', 'sampanya'], finish: 'champagne' },
  { stems: ['brass', 'pirinc'], finish: 'brass' },
  { stems: ['bronze', 'bronz'], finish: 'bronze' },
  { stems: ['chrome', 'krom'], finish: 'chrome' },
  { stems: ['gold', 'golden', 'altin', 'yaldiz'], finish: 'gold' },
];

export interface ColourDemand {
  /** `#RRGGBB`, upper case. */
  hex: string;
  /** sRGB 0–1, as `mat(color=...)` takes it. */
  srgb: [number, number, number];
  /** The English part the vendor named near the hex (`legs`), or null when none (then any one material). */
  part: string | null;
  /** The metallic finish named with it, or null. */
  metal: MetalFinish | null;
  /** Where it came from. */
  source: 'product' | 'hint' | 'request';
}

/** Turkish-safe lower case, folded to ASCII (`Şampanya altını` → `sampanya altini`). */
export function fold(text: string): string {
  return text.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Whole words only: the stem itself, or the stem with a plural or possessive ending (`legs`, `ayakları`, `altını`,
 * `tablası`). A locative or other ending is another word: `altında` is "under", `toplam` is not a top.
 */
const ENDINGS = new Set(['', 's', 'es', 'i', 'u', 'si', 'su', 'in', 'un', 'nin', 'nun', 'ni', 'nu', 'yi', 'yu', 'ini', 'unu', 'lar', 'ler', 'lari', 'leri', 'larin', 'lerin', 'larini', 'lerini']);
const isWord = (word: string, stem: string): boolean => word.startsWith(stem) && ENDINGS.has(word.slice(stem.length));
export const partOf = (word: string) => PART_WORDS.find((entry) => entry.stems.some((stem) => isWord(word, stem)));
const metalOf = (word: string) => METAL_WORDS.find((entry) => entry.stems.some((stem) => isWord(word, stem)))?.finish ?? null;

/**
 * The colour demands in the vendor's words, in order, at most `COLOUR_MAX_DEMANDS` (a later demand for the same part
 * replaces an earlier one: a revision sentence outweighs the product's hint). A clause (split at `.`, `;`, `,`, a new line,
 * "ve", "and") holds at most one part: the part word before the hex nearest to it, else the first after it, else the part
 * of the clause just before when that one named a part and no colour ("ayak, şampanya altını #CDB696").
 */
export function colourDemandsOf(texts: readonly { text: string | null | undefined; source: ColourDemand['source'] }[]): ColourDemand[] {
  const out: ColourDemand[] = [];
  for (const { text, source } of texts) {
    if (!text) continue;
    let carried: (typeof PART_WORDS)[number] | null = null;
    for (const clause of text.slice(0, 2000).split(/[.;,\n]|\s(?:ve|and)\s/i)) {
      const hexes = [...clause.matchAll(/#([0-9a-fA-F]{6})(?![0-9a-fA-F])/g)];
      const previous = carried;
      // A clause that names a part and gives no colour hands its part to the next clause.
      carried = hexes.length === 0 ? fold(clause).split(/[^a-z0-9]+/).map(partOf).filter((entry) => entry !== undefined).at(-1) ?? null : null;
      for (const match of hexes) {
        const before = fold(clause.slice(0, match.index)).split(/[^a-z0-9]+/).filter((word) => word.length > 0);
        const after = fold(clause.slice(match.index + match[0].length)).split(/[^a-z0-9]+/).filter((word) => word.length > 0);
        const part = [...before].reverse().map(partOf).find((entry) => entry !== undefined) ?? after.map(partOf).find((entry) => entry !== undefined) ?? previous ?? null;
        const metal = [...before, ...after].map(metalOf).find((finish) => finish !== null) ?? null;
        const hex = `#${match[1]!.toUpperCase()}`;
        const value = parseInt(match[1]!, 16);
        const srgb: [number, number, number] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((c) => Math.round((c / 255) * 1000) / 1000) as [number, number, number];
        // A hex in a product's name or category with neither a part nor a finish word may be a code, not a colour: not taken.
        if (source === 'product' && !part && metal === null) continue;
        const demand: ColourDemand = { hex, srgb, part: part?.part ?? null, metal, source };
        const same = out.findIndex((other) => other.part === demand.part);
        if (same >= 0) out.splice(same, 1);
        out.push(demand);
      }
    }
  }
  return out.slice(-COLOUR_MAX_DEMANDS);
}

/** OC-21 B: `later` over `earlier`, part by part (a revision keeps the base's demands; its sentence outweighs them). */
export function mergeDemands(earlier: readonly ColourDemand[], later: readonly ColourDemand[]): ColourDemand[] {
  const out = earlier.filter((demand) => !later.some((other) => other.part === demand.part));
  return [...out, ...later].slice(-COLOUR_MAX_DEMANDS);
}

/** A stored demand read back into its closed shape, or null. */
export function colourDemandOf(value: unknown): ColourDemand | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.hex !== 'string' || !/^#[0-9A-F]{6}$/.test(raw.hex)) return null;
  const part = raw.part === null ? null : PART_WORDS.find((entry) => entry.part === raw.part)?.part;
  if (part === undefined) return null;
  const metal = raw.metal === null ? null : (METAL_FINISHES as readonly unknown[]).includes(raw.metal) ? raw.metal as MetalFinish : undefined;
  if (metal === undefined || (raw.source !== 'product' && raw.source !== 'hint' && raw.source !== 'request')) return null;
  const value6 = parseInt(raw.hex.slice(1), 16);
  const srgb = [(value6 >> 16) & 255, (value6 >> 8) & 255, value6 & 255].map((c) => Math.round((c / 255) * 1000) / 1000) as [number, number, number];
  return { hex: raw.hex, srgb, part, metal, source: raw.source };
}

/** `color=(0.804, 0.714, 0.588)` and, for a metal, its metallic and roughness: what the agent writes in `mat`. */
export function matArguments(demand: ColourDemand): string {
  const preset = demand.metal ? METAL_PRESETS[demand.metal] : null;
  return `color=(${demand.srgb.join(', ')})${preset ? `, metallic=${preset.metallic}, roughness=${preset.roughness}` : ''}`;
}

/** The demands as the agent reads them in its first message. */
export function colourDemandsText(demands: readonly ColourDemand[]): string {
  return 'Exact colours the vendor gave (they outweigh the photos; checked in code at finish):\n'
    + demands.map((demand) => `- ${demand.part ?? 'the main material (the part the vendor means)'}: ${demand.hex}${demand.metal ? ` (${demand.metal}, metallic)` : ''}: mat("<name>", ${matArguments(demand)})`).join('\n');
}

// ------------------------------------------------------------------------------------------------------- the build

export interface MaterialColour { name: string; srgb255: [number, number, number]; metallic: number; roughness: number }

/** The materials of a GLB with their declared colours, read from its JSON chunk; [] when it cannot be read. */
export function glbMaterialColours(glb: Uint8Array | null): MaterialColour[] {
  if (!glb) return [];
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'glTF' || bytes.readUInt32LE(16) !== 0x4e4f534a) return [];
  const length = bytes.readUInt32LE(12);
  if (length > bytes.length - 20 || length > 8 * 1024 * 1024) return [];
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8', 20, 20 + length)); } catch { return []; }
  const materials = typeof json === 'object' && json !== null && Array.isArray((json as { materials?: unknown }).materials) ? (json as { materials: unknown[] }).materials : [];
  const out: MaterialColour[] = [];
  materials.slice(0, 64).forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null) return;
    const material = raw as { name?: unknown; pbrMetallicRoughness?: { baseColorFactor?: unknown; metallicFactor?: unknown; roughnessFactor?: unknown } };
    const name = typeof material.name === 'string' && material.name.length > 0 ? material.name : `material${index}`;
    if (out.some((other) => other.name === name)) return;
    const pbr = material.pbrMetallicRoughness ?? {};
    const factor = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 3 && pbr.baseColorFactor.every((v) => typeof v === 'number' && Number.isFinite(v)) ? pbr.baseColorFactor as number[] : [1, 1, 1];
    const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
    out.push({ name, srgb255: linearToSrgb255(factor), metallic: num(pbr.metallicFactor, 1), roughness: num(pbr.roughnessFactor, 1) });
  });
  return out;
}

/** CIEDE2000 between a material's colour and a demand. */
export const demandDeltaE = (colour: readonly number[], demand: ColourDemand): number =>
  deltaE2000(srgbToLab(colour), srgbToLab(demand.srgb.map((c) => c * 255)));

/** The build's parts a demand names (by the English words of its part), or every part when it names none. */
function partsFor(demand: ColourDemand, parts: readonly { name: string; material: string | null }[]): { name: string; material: string | null }[] {
  if (demand.part === null) return [...parts];
  const named = (part: string) => {
    const words = PART_WORDS.find((entry) => entry.part === part)?.names ?? [];
    return parts.filter((entry) => [...nameTokens(entry.name)].some((token) => words.includes(token)));
  };
  const found = named(demand.part);
  // A pedestal table's "ayak" is its base: legs fall back to the base's names.
  return found.length === 0 && demand.part === 'legs' ? named('base') : found;
}

/** OC-21c: the words that make a revision sentence about a material's texture (folded stems; `desenli`, `textured` too). */
const TEXTURE_STEMS = ['doku', 'damar', 'desen', 'kaplama', 'texture', 'grain', 'pattern'];
const TEXTURE_ENDINGS = ['li', 'lu', 'd', 'ed', 'y'];
const isTextureWord = (word: string): boolean => TEXTURE_STEMS.some((stem) => isWord(word, stem) || (word.startsWith(stem) && TEXTURE_ENDINGS.includes(word.slice(stem.length))));

/**
 * OC-21c: the base's materials a revision sentence asks about for their texture (grain, pattern, veneer: `doku`, `damar`,
 * `desen`, `kaplama`). With a texture word, the materials of the parts the sentence names (by the part words, as the
 * colour demands read them, or by a material's own name); when it names none, every material. Without one, none.
 */
export function textureRequestMaterials(sentence: string | null | undefined, parts: readonly { name: string; material: string | null }[]): string[] {
  if (!sentence) return [];
  const words = fold(sentence.slice(0, 2000)).split(/[^a-z0-9]+/).filter((word) => word.length > 0);
  if (!words.some(isTextureWord)) return [];
  const all = [...new Set(parts.flatMap((part) => (part.material ? [part.material] : [])))];
  const named = new Set<string>();
  for (const entry of words.map(partOf).filter((found) => found !== undefined)) {
    for (const part of partsFor({ part: entry.part } as ColourDemand, parts)) if (part.material) named.add(part.material);
  }
  for (const material of all) if ([...nameTokens(material)].some((token) => token.length > 2 && words.some((word) => isWord(word, token)))) named.add(material);
  return named.size > 0 ? all.filter((material) => named.has(material)) : all;
}

/**
 * OC-21 B, the finish-time gate: what is wrong with the build's colours against the demands, as the agent reads it. A
 * demand with a part: every part of that name has a material within `COLOUR_MAX_DELTA_E` of the hex (and metallic for a
 * metal); none named so is a failure. Without a part: at least one material is.
 */
export function colourFailures(demands: readonly ColourDemand[], report: Pick<PhotoModelSculptReport, 'parts'>, materials: readonly MaterialColour[]): string[] {
  const failures: string[] = [];
  const byName = new Map(materials.map((material) => [material.name, material]));
  const fits = (material: MaterialColour | undefined, demand: ColourDemand) => material !== undefined && demandDeltaE(material.srgb255, demand) <= COLOUR_MAX_DELTA_E
    && (demand.metal === null || material.metallic >= 0.9);
  for (const demand of demands) {
    const parts = partsFor(demand, report.parts.map((part) => ({ name: part.name, material: part.material ?? null })));
    const advice = `mat("<name>", ${matArguments(demand)})`;
    if (parts.length === 0) {
      failures.push(`the vendor gave ${demand.hex} for the ${demand.part}; no part of the build is named for it: name the part (in English, e.g. ${demand.part}) and give it ${advice}`);
      continue;
    }
    if (demand.part === null) {
      if (!parts.some((part) => fits(byName.get(part.material ?? ''), demand))) failures.push(`the vendor gave ${demand.hex}; no material of the build has it: give the material it names ${advice}`);
      continue;
    }
    const wrong = [...new Set(parts.filter((part) => !fits(byName.get(part.material ?? ''), demand)).map((part) => part.material ?? 'no material'))];
    if (wrong.length > 0) failures.push(`the ${demand.part} must be ${demand.hex}${demand.metal ? ` (${demand.metal}, metallic)` : ''}: material ${wrong.slice(0, 4).join(', ')} is not; use ${advice}`);
  }
  return failures;
}

/**
 * What FINISH sets on one material of the named parts: the demanded colour (linear, as glTF holds it) and, for a metal, its
 * preset. `parts` are the named parts that use it: when other parts use the material too, FINISH gives the named parts a
 * copy of it and pins only the copy (`applyPins`), so a shared walnut is never recoloured on the parts the vendor did not name.
 */
export interface ColourPin { material: string; parts: string[]; hex: string; linear: [number, number, number]; metallic: number | null; roughness: number | null }

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * OC-21 B: what FINISH pins: for each demand with a part, each material of its parts with the parts that use it. A demand
 * with no part pins nothing (the finish gate still holds it): which material it meant is a guess. A later demand for the
 * same parts replaces an earlier one.
 */
export function colourPins(demands: readonly ColourDemand[], report: Pick<PhotoModelSculptReport, 'parts'>): ColourPin[] {
  const pins = new Map<string, ColourPin>();
  const parts = report.parts.map((part) => ({ name: part.name, material: part.material ?? null }));
  for (const demand of demands) {
    if (demand.part === null) continue;
    const named = partsFor(demand, parts);
    const preset = demand.metal ? METAL_PRESETS[demand.metal] : null;
    for (const material of new Set(named.map((part) => part.material).filter((name): name is string => name !== null))) {
      const own = named.filter((part) => part.material === material).map((part) => part.name);
      pins.set(`${material}|${own.join(',')}`, { material, parts: own, hex: demand.hex, linear: demand.srgb.map(toLinear) as [number, number, number], metallic: preset?.metallic ?? null, roughness: preset?.roughness ?? null });
    }
  }
  return [...pins.values()];
}

// ------------------------------------------------------------------------------------- OC-25: a revision's colour request

/**
 * OC-25 (F2 of the OC-17 end-to-end test, owner 2026-12-14): in a revision the vendor's newest words about a part's colour
 * win. A hex in the sentence is a demand as before (it replaces the hint's). A sentence that asks for a lighter, darker or
 * another colour for a part, or names another metal finish for it without a hex, RELEASES that part's earlier exact colour:
 * the demand leaves the round (no gate, no pin at FINISH), the agent is told and sets the colour, and the change is recorded.
 * A release holds for later revisions too, until a sentence gives that part a hex again.
 */
export type ColourShift = 'LIGHTER' | 'DARKER' | 'OTHER' | 'FINISH';
/** `part` null: the sentence asked a change without naming a part (it reaches only a demand that names none either). */
export interface ColourShiftRequest { part: string | null; shift: ColourShift; metal: MetalFinish | null }
/** At most this many releases are kept (more than the parts the vendor can name, `PART_WORDS`, plus the part-less one). */
export const COLOUR_RELEASES_MAX = 32;
export interface ColourRelease {
  /** null: the part-less demand (a hint's hex with no part word) was released. */
  part: string | null;
  shift: ColourShift;
  /** The exact colour that no longer holds, and its finish. */
  from: string;
  fromMetal: MetalFinish | null;
  /** The finish the sentence named, or null. */
  metal: MetalFinish | null;
  /** The base version the releasing revision edited (this round's releases carry the round's own base). */
  baseN: number;
}

const COLOUR_CONTEXT_STEMS = ['renk', 'reng', 'ton', 'colour', 'color', 'shade', 'tone', 'hue'];
const CHANGE_STEMS = ['farkli', 'baska', 'different', 'another', 'other', 'new', 'yeni'];
/** Change verbs by their start, whatever the ending: değiş, değiştir, değişsin, değiştirin, değişik; change, changed. */
const CHANGE_PREFIXES = ['degis', 'chang'];
const isAny = (word: string, stems: readonly string[]) => stems.some((stem) => isWord(word, stem));
const isChange = (word: string) => isAny(word, CHANGE_STEMS) || CHANGE_PREFIXES.some((prefix) => word.startsWith(prefix));
/** A clause that keeps or negates ("aynı kalsın", "daha açık olmasın", "don't change", "keep") asks for no change. */
const KEEP_WORDS = new Set(['ayni', 'kalsin', 'kalmali', 'olmasin', 'olmamali', 'degil', 'degistirme', 'degistirmeyin', 'degismesin', 'keep', 'same', 'unchanged', 'dont', 'not', 'never', 'without']);
const keeps = (words: readonly string[]) => words.some((word, index) => KEEP_WORDS.has(word) || (word === 'don' && words[index + 1] === 't'));

/**
 * The colour changes a revision sentence asks for, per part, without a hex (a clause with a hex is a demand, `colourDemandsOf`).
 * A clause holds at most one part: its last part word, else the part of the clause just before when that clause named a
 * part and asked nothing about colour ("ayaklar, biraz daha açık"); else none (part null: it reaches only a part-less
 * demand). `açık`/`light`/`dark` count only with a colour word (renk, ton, colour, shade, a metal finish) or `daha`/`more`
 * before them: "kapak açık" is an open door, not a lighter one. `lighter`, `paler`, `darker`, `koyu`, `koyulaş…` and
 * `açıklaş…` count alone. "Another colour" needs a colour word and a change word (`değiş…`, `chang…`, farklı, başka,
 * another…). A metal finish named alone, after the part word ("ayaklar krom olsun"), is FINISH; one before it ("altın ayaklar
 * daha kalın olsun") describes the part and asks nothing. A clause that keeps or negates (`KEEP_WORDS`: aynı, kalsın, değil,
 * olmasın, keep, not…) asks for no change.
 */
export function colourShiftsOf(sentence: string | null | undefined): ColourShiftRequest[] {
  if (!sentence) return [];
  const out: ColourShiftRequest[] = [];
  let carried: string | null = null;
  for (const clause of sentence.slice(0, 2000).split(/[.;,\n]|\s(?:ve|and)\s/i)) {
    const words = fold(clause).split(/[^a-z0-9]+/).filter((word) => word.length > 0);
    const own = words.map(partOf).filter((entry) => entry !== undefined).at(-1)?.part ?? null;
    const previous = carried;
    // Handed on only by a clause that asked nothing about colour (set again below when it asks nothing).
    carried = null;
    if (/#[0-9a-fA-F]{6}(?![0-9a-fA-F])/.test(clause) || keeps(words)) continue;
    const metal = words.map(metalOf).find((finish) => finish !== null) ?? null;
    const context = metal !== null || words.some((word) => isAny(word, COLOUR_CONTEXT_STEMS));
    const graded = (index: number) => context || (index > 0 && ['daha', 'more', 'bit'].includes(words[index - 1]!)) || (index > 1 && ['daha', 'more'].includes(words[index - 2]!));
    let shift: ColourShift | null = null;
    words.forEach((word, index) => {
      if (shift) return;
      if (['lighter', 'paler', 'brighter'].includes(word) || word.startsWith('aciklas') || (['acik', 'light', 'pale'].includes(word) && graded(index))) shift = 'LIGHTER';
      else if (word === 'darker' || word.startsWith('koyu') || (word === 'dark' && graded(index))) shift = 'DARKER';
    });
    if (!shift && words.some((word) => isAny(word, COLOUR_CONTEXT_STEMS)) && words.some(isChange)) shift = 'OTHER';
    const part = own ?? previous;
    const partAt = own ? words.findLastIndex((word) => partOf(word)?.part === own) : -1;
    if (!shift && metal !== null && words.findIndex((word) => metalOf(word) !== null) > partAt) shift = 'FINISH';
    if (!shift) {
      carried = own;
      continue;
    }
    const same = out.findIndex((other) => other.part === part);
    if (same >= 0) out.splice(same, 1);
    out.push({ part, shift, metal });
  }
  return out;
}

/** A pedestal table's "ayak" is its base (as `partsFor`): a request for one part reaches a demand of the other. */
const samePart = (a: string | null, b: string | null): boolean => a !== null && b !== null && (a === b || (['legs', 'base'].includes(a) && ['legs', 'base'].includes(b)));
/** As `samePart`, and the part-less request reaches the part-less demand (and only it). */
const sameKey = (a: string | null, b: string | null): boolean => (a === null && b === null) || samePart(a, b);

/**
 * OC-25: a revision's demands, newest words last. Order: the product's and the hint's words; over them, what the base
 * version recorded (`inherited`, earlier revisions' demands included), without a part an earlier revision released; over
 * that, this sentence: its hexes (a hex given again ends that part's release), then its colour changes, which release the
 * part's demand (a finish named alone releases it only when it differs from the demand's own; a change that names no part
 * releases the part-less demand, a hint's hex with no part word). Returns the demands, every
 * release that holds (`released`, earlier ones kept) and this round's (`changes`).
 */
export function revisionColours(input: {
  words: readonly ColourDemand[]; inherited: readonly ColourDemand[]; released: readonly ColourRelease[]; request: string | null | undefined; baseN: number;
}): { demands: ColourDemand[]; released: ColourRelease[]; changes: ColourRelease[] } {
  const asked = colourDemandsOf([{ text: input.request, source: 'request' }]);
  let released = input.released.filter((release) => !asked.some((demand) => sameKey(demand.part, release.part)));
  const held = (demand: ColourDemand) => !input.released.some((release) => sameKey(demand.part, release.part));
  let demands = mergeDemands(mergeDemands(input.words.filter(held), input.inherited.filter(held)), asked);
  const changes: ColourRelease[] = [];
  for (const request of colourShiftsOf(input.request)) {
    if (asked.some((demand) => sameKey(demand.part, request.part))) continue;
    const current = demands.find((demand) => sameKey(demand.part, request.part));
    if (!current) continue;
    if (request.shift === 'FINISH' && request.metal === current.metal) continue;
    demands = demands.filter((demand) => demand !== current);
    const release: ColourRelease = { part: current.part, shift: request.shift, from: current.hex, fromMetal: current.metal, metal: request.metal ?? (request.shift === 'FINISH' ? null : current.metal), baseN: input.baseN };
    released = [...released.filter((other) => !sameKey(other.part, release.part)), release];
    changes.push(release);
  }
  return { demands, released: released.slice(-COLOUR_RELEASES_MAX), changes };
}

/** A stored release read back into its closed shape, or null. */
export function colourReleaseOf(value: unknown): ColourRelease | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const part = raw.part === null ? null : PART_WORDS.find((entry) => entry.part === raw.part)?.part;
  const metalOrNull = (metal: unknown): MetalFinish | null | undefined => (metal === null ? null : (METAL_FINISHES as readonly unknown[]).includes(metal) ? metal as MetalFinish : undefined);
  const metal = metalOrNull(raw.metal);
  const fromMetal = metalOrNull(raw.fromMetal);
  if (part === undefined || metal === undefined || fromMetal === undefined || typeof raw.from !== 'string' || !/^#[0-9A-F]{6}$/.test(raw.from)) return null;
  if (!['LIGHTER', 'DARKER', 'OTHER', 'FINISH'].includes(raw.shift as string) || !Number.isInteger(raw.baseN) || (raw.baseN as number) < 1) return null;
  return { part, shift: raw.shift as ColourShift, from: raw.from, fromMetal, metal, baseN: raw.baseN as number };
}

const partLabel = (part: string | null): string => part ?? 'the main material (the part the vendor means)';
const SHIFT_WORDS: Readonly<Record<ColourShift, string>> = { LIGHTER: 'a lighter shade than', DARKER: 'a darker shade than', OTHER: 'another colour than', FINISH: 'another finish than' };

/** The agent's lines for this round's releases (in the round's first message, after the exact colours). */
export function colourChangesText(changes: readonly ColourRelease[]): string {
  return 'Colour changes the vendor asks for in this revision (their newest words win over the earlier exact colour, which no longer holds):\n'
    + changes.map((change) => `- ${partLabel(change.part)}: ${SHIFT_WORDS[change.shift]} ${change.from}${change.fromMetal ? ` (${change.fromMetal})` : ''}`
      + `${change.metal ? `, ${change.metal}, metallic: mat("<name>", color=(r, g, b), metallic=${METAL_PRESETS[change.metal].metallic}, roughness=${METAL_PRESETS[change.metal].roughness})` : ''}`
      + `: choose the new colour yourself from the sentence and write it in mat(); checked in code at finish (it must differ from ${change.from}${change.shift === 'LIGHTER' ? ' and be lighter' : change.shift === 'DARKER' ? ' and be darker' : ''}).`).join('\n');
}

/** The smallest change a release asks for: CIELAB lightness for lighter or darker, CIEDE2000 otherwise. */
export const COLOUR_SHIFT_MIN_L = 2;

/**
 * OC-25, the finish-time gate of this round's releases: every material of the released part differs from the colour that no
 * longer holds (lighter or darker in CIELAB L* by `COLOUR_SHIFT_MIN_L`; another colour or finish by more than
 * `COLOUR_MAX_DELTA_E`), and is metallic when the sentence named a metal. A part-less release (which material carried the
 * part-less hex is not known) only asks that no material keep that colour (CIEDE2000 above `COLOUR_MAX_DELTA_E`).
 */
export function colourShiftFailures(changes: readonly ColourRelease[], report: Pick<PhotoModelSculptReport, 'parts'>, materials: readonly MaterialColour[]): string[] {
  const failures: string[] = [];
  const byName = new Map(materials.map((material) => [material.name, material]));
  const parts = report.parts.map((part) => ({ name: part.name, material: part.material ?? null }));
  for (const change of changes) {
    const from = { hex: change.from, srgb: hexSrgb(change.from), part: change.part, metal: null, source: 'request' } as ColourDemand;
    const fromL = srgbToLab(from.srgb.map((c) => c * 255))[0];
    if (change.part === null) {
      const kept = [...new Set(parts.filter((part) => {
        const material = byName.get(part.material ?? '');
        return material !== undefined && demandDeltaE(material.srgb255, from) <= COLOUR_MAX_DELTA_E;
      }).map((part) => part.material!))];
      if (kept.length > 0) failures.push(`the vendor asked for ${SHIFT_WORDS[change.shift]} ${change.from}: material ${kept.slice(0, 4).join(', ')} still has it; change its colour in mat()`);
      continue;
    }
    const named = partsFor(from, parts);
    const fits = (material: MaterialColour | undefined) => {
      if (!material || (change.metal !== null && material.metallic < 0.9)) return false;
      const lightness = srgbToLab(material.srgb255)[0];
      if (change.shift === 'LIGHTER') return lightness >= fromL + COLOUR_SHIFT_MIN_L;
      if (change.shift === 'DARKER') return lightness <= fromL - COLOUR_SHIFT_MIN_L;
      return demandDeltaE(material.srgb255, from) > COLOUR_MAX_DELTA_E;
    };
    const wrong = [...new Set(named.filter((part) => !fits(byName.get(part.material ?? ''))).map((part) => part.material ?? 'no material'))];
    if (named.length === 0) failures.push(`the vendor asked the ${change.part} for ${SHIFT_WORDS[change.shift]} ${change.from}; no part of the build is named for it: name the part (in English, e.g. ${change.part})`);
    else if (wrong.length > 0) failures.push(`the vendor asked the ${change.part} for ${SHIFT_WORDS[change.shift]} ${change.from}${change.metal ? ` (${change.metal}, metallic)` : ''}: material ${wrong.slice(0, 4).join(', ')} is not; change its colour in mat()`);
  }
  return failures;
}

const hexSrgb = (hex: string): [number, number, number] => {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((c) => Math.round((c / 255) * 1000) / 1000) as [number, number, number];
};

/** OC-25: the build's materials of a part (by its English words, as the gate and the pins find them). */
export function partMaterials(part: string, report: Pick<PhotoModelSculptReport, 'parts'>): string[] {
  const named = partsFor({ part } as ColourDemand, report.parts.map((entry) => ({ name: entry.name, material: entry.material ?? null })));
  return [...new Set(named.map((entry) => entry.material).filter((name): name is string => name !== null))];
}

/** The agent's line for releases of earlier revisions that still hold (in every later revision's first message). */
export function colourReleasedText(released: readonly ColourRelease[]): string {
  return 'Exact colours an earlier revision released (the vendor asked for a change; they no longer hold, whatever the material note says):\n'
    + released.map((release) => `- ${partLabel(release.part)}: ${release.from} no longer holds; keep the colour the program writes unless the request below asks otherwise.`).join('\n');
}

/** What a part's materials ended as on the finished model, as `#RRGGBB` (the build report's record of the colour used). */
export function partColours(part: string | null, report: Pick<PhotoModelSculptReport, 'parts'>, materials: readonly MaterialColour[]): { material: string; hex: string; metallic: number }[] {
  const named = partsFor({ part } as ColourDemand, report.parts.map((entry) => ({ name: entry.name, material: entry.material ?? null })));
  const byName = new Map(materials.map((material) => [material.name, material]));
  const hex = (c: readonly number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  return [...new Set(named.map((entry) => entry.material).filter((name): name is string => name !== null))]
    .flatMap((name) => { const found = byName.get(name); return found ? [{ material: name, hex: hex(found.srgb255), metallic: found.metallic }] : []; });
}
