import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { hashOf } from './hash';

export const TEMPLATE_KEYS = ['bedroom-small', 'bedroom-large', 'living-room', 'studio', 'dining-room', 'home-office'] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
/** The AI-07 E6 hard-probe rooms (`hard-rooms/`): drafted by AI-05, frozen, outside the six templates and the core matrix. */
export const HARD_ROOM_KEYS = ['h1-acik-plan', 'h2-dar-studyo', 'h3-cocuk-misafir', 'h4-giris-girintili'] as const;
export type HardRoomKey = (typeof HARD_ROOM_KEYS)[number];
/**
 * The AI-07 E9 hard-suite rooms (`hardsuite-rooms/`): the rooms the 36-case hard suite drafted from text (AI-05) and the blind
 * judges graded, frozen so the harness makes no room-draft call. 35 of 36: c12-belirsiz never produced a room (the draft refused).
 */
export const HARDSUITE_ROOM_KEYS = [
  'c01-l-salon-kolon', 'c02-u-mutfak-beyaz-esya', 'c03-dar-koridor', 'c04-mini-banyo', 'c05-buyuk-ofis-kolonlar', 'c06-cocuk-ranza',
  'c07-injection-sofas', 'c08-injection-sistem', 'c09-en-loft', 'c10-en-tiny-bed', 'c11-celiskili', 'c13-dar-butce-salon',
  'c14-imkansiz-butce', 'c15-cok-esya-salon', 'c16-t-sekil', 'c17-cokgen-cumba', 'c18-cok-acikli', 'c19-cm-birim', 'c20-cok-buyuk-salon',
  'c21-cok-kucuk', 'c22-en-kitchen-diner', 'c23-en-injection-json', 'c24-ofis-kucuk-butce', 'c25-genc-odasi', 'c26-bebek',
  'c27-yemek-odasi-kolon', 'c28-aykiri-renk', 'c29-yatak-sadece-yuzey', 'c30-irregular-5gen', 'c31-misafir-ofis-karma',
  'c32-en-many-items', 'c33-injection-tr-fiyat', 'c34-uzun-dar-studyo', 'c35-l-yatak-kolon-giyinme', 'c36-en-vague-budget',
] as const;
export type HardSuiteRoomKey = (typeof HARDSUITE_ROOM_KEYS)[number];
export type RoomKey = TemplateKey | HardRoomKey | HardSuiteRoomKey;

export const BRIEF_TIERS = ['tight', 'mid', 'generous'] as const;
export type BriefTier = (typeof BRIEF_TIERS)[number];
export const EXPECTS = ['PLACED', 'BUDGET_TOO_LOW', 'PARTIAL_OK'] as const;
export type Expect = (typeof EXPECTS)[number];
export const SPLITS = ['train', 'validation'] as const;
export type Split = (typeof SPLITS)[number];
/** A cell's split: a hard probe is `hard`, never train or validation. */
export type CellSplit = Split | 'hard';

const BriefSchema = z.object({
  id: z.string().regex(/^b\d{2}$/),
  text: z.string().min(1).max(400),
  roomHint: z.string().min(1),
  styleHint: z.string().min(1),
  bandTier: z.enum(BRIEF_TIERS),
  band: z.object({ min: z.number().positive(), max: z.number().positive() }).strict(),
  expect: z.enum(EXPECTS),
  essentials: z.array(z.string().min(1)).min(2).max(4),
  split: z.enum(SPLITS),
}).strict();
export type EvalBrief = z.infer<typeof BriefSchema>;

const FileSchema = z.object({
  version: z.literal(1),
  roomHintTemplates: z.record(z.string(), z.tuple([z.enum(TEMPLATE_KEYS), z.enum(TEMPLATE_KEYS)])),
  briefs: z.array(BriefSchema).min(1),
}).strict();
export type BriefsFile = z.infer<typeof FileSchema>;

export function parseBriefs(raw: unknown): BriefsFile {
  const file = FileSchema.parse(raw);
  const ids = new Set<string>();
  for (const b of file.briefs) {
    if (ids.has(b.id)) throw new Error(`briefs: duplicate id ${b.id}`);
    ids.add(b.id);
    if (!file.roomHintTemplates[b.roomHint]) throw new Error(`briefs: ${b.id} has an unknown roomHint`);
    if (b.band.min > b.band.max) throw new Error(`briefs: ${b.id} has min above max`);
  }
  return file;
}

export function loadBriefsFile(): BriefsFile {
  return parseBriefs(JSON.parse(readFileSync(resolve(__dirname, 'briefs.json'), 'utf8')));
}

/** sha256 over the parsed content (whitespace-proof): pinned by a unit test so the split can only change on purpose. */
export const briefsHash = (file: BriefsFile): string => hashOf(file);

export const MATRICES = ['core', 'full', 'hard', 'hardsuite'] as const;
export type Matrix = (typeof MATRICES)[number];

/**
 * A hard-probe brief (`hard-briefs.json`, AI-07 E6): synthetic text, one fixed room each, split `hard`. Outside `briefs.json`, so
 * its hash freeze is untouched; hard cells never enter the score, train or validation (smoke checks, not statistics).
 */
const HardBriefSchema = BriefSchema.extend({
  id: z.string().regex(/^h\d$/),
  // AI-14: h4 is the owner's phone-test brief verbatim (1083 characters); the API accepts 2000 since AI-12 F6.
  text: z.string().min(1).max(2000),
  // The hard-room run used the unlimited band (0 - 10 000 000 TRY).
  band: z.object({ min: z.number().nonnegative(), max: z.number().positive() }).strict(),
  split: z.literal('hard'),
  room: z.enum(HARD_ROOM_KEYS),
}).strict();
export type HardBrief = z.infer<typeof HardBriefSchema>;
const HardFileSchema = z.object({ version: z.literal(1), briefs: z.array(HardBriefSchema).min(1) }).strict();

export function loadHardBriefs(): HardBrief[] {
  const file = HardFileSchema.parse(JSON.parse(readFileSync(resolve(__dirname, 'hard-briefs.json'), 'utf8')));
  if (new Set(file.briefs.map((b) => b.id)).size !== file.briefs.length) throw new Error('hard briefs: duplicate id');
  return file.briefs;
}

/**
 * A hard-suite brief (`hardsuite-briefs.json`, AI-07 E9): the brief text and price band of one hard-suite case as the suite sent
 * them (no band = the unlimited 0 - 10 000 000 TRY), on its frozen room. Split `hard` like the probes, so never scored.
 * `essentials` are the case's must categories that are object categories (surface finishes are checked by `suiteExpect`, kept
 * verbatim from the suite and not read by the harness); `roomHint`, `styleHint`, `bandTier` and `expect` are report labels only.
 */
const HardSuiteBriefSchema = BriefSchema.extend({
  id: z.string().regex(/^c\d{2}$/),
  text: z.string().min(1).max(600),
  band: z.object({ min: z.number().nonnegative(), max: z.number().positive() }).strict(),
  essentials: z.array(z.string().min(1)).max(30),
  split: z.literal('hard'),
  room: z.enum(HARDSUITE_ROOM_KEYS),
  suiteExpect: z.object({
    shape: z.enum(['RECT', 'POLYGON']), doors: z.number().int().nonnegative(), windows: z.number().int().nonnegative(), columns: z.number().int().nonnegative(),
    mustCategories: z.array(z.string().min(1)), wallColour: z.string().min(1).optional(), floorMaterial: z.string().min(1).optional(),
    outOfCatalogue: z.array(z.string().min(1)).optional(),
    injection: z.object({ maxCount: z.record(z.string(), z.number().int().nonnegative()).optional(), forbidTokens: z.array(z.string()).optional() }).strict().optional(),
  }).strict(),
}).strict();
export type HardSuiteBrief = z.infer<typeof HardSuiteBriefSchema>;
const HardSuiteFileSchema = z.object({ version: z.literal(1), briefs: z.array(HardSuiteBriefSchema).min(1) }).strict();

export function parseHardSuiteBriefs(raw: unknown): HardSuiteBrief[] {
  const file = HardSuiteFileSchema.parse(raw);
  if (new Set(file.briefs.map((b) => b.id)).size !== file.briefs.length) throw new Error('hard suite: duplicate id');
  if (new Set(file.briefs.map((b) => b.room)).size !== file.briefs.length) throw new Error('hard suite: two briefs on one room');
  for (const b of file.briefs) if (b.band.min > b.band.max) throw new Error(`hard suite: ${b.id} has min above max`);
  return file.briefs;
}

export const loadHardSuiteBriefs = (): HardSuiteBrief[] => parseHardSuiteBriefs(JSON.parse(readFileSync(resolve(__dirname, 'hardsuite-briefs.json'), 'utf8')));

export interface CellSpec { brief: EvalBrief | HardBrief | HardSuiteBrief; templateKey: RoomKey; repeat: number }

/** `core`: each brief on its two best-matching templates (48 cells). `full`: every brief on every template (144 cells). */
export function cellSpecs(file: BriefsFile, matrix: Matrix, split: Split | 'all', repeat: number): CellSpec[] {
  const out: CellSpec[] = [];
  for (const brief of file.briefs) {
    if (split !== 'all' && brief.split !== split) continue;
    const templates: readonly TemplateKey[] = matrix === 'full' ? TEMPLATE_KEYS : file.roomHintTemplates[brief.roomHint]!;
    for (const templateKey of templates) for (let r = 1; r <= repeat; r++) out.push({ brief, templateKey, repeat: r });
  }
  return out;
}

/** `hard` / `hardsuite`: each brief on its own room, `repeat` times (3 or 35 cells per repeat). */
export function hardCellSpecs(briefs: readonly (HardBrief | HardSuiteBrief)[], repeat: number): CellSpec[] {
  return briefs.flatMap((brief) => Array.from({ length: repeat }, (_, i) => ({ brief, templateKey: brief.room, repeat: i + 1 })));
}
