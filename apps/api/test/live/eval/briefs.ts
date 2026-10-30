import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { hashOf } from './hash';

export const TEMPLATE_KEYS = ['bedroom-small', 'bedroom-large', 'living-room', 'studio', 'dining-room', 'home-office'] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
/** The AI-07 E6 hard-probe rooms (`hard-rooms/`): drafted by AI-05, frozen, outside the six templates and the core matrix. */
export const HARD_ROOM_KEYS = ['h1-acik-plan', 'h2-dar-studyo', 'h3-cocuk-misafir'] as const;
export type HardRoomKey = (typeof HARD_ROOM_KEYS)[number];
export type RoomKey = TemplateKey | HardRoomKey;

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

export const MATRICES = ['core', 'full', 'hard'] as const;
export type Matrix = (typeof MATRICES)[number];

/**
 * A hard-probe brief (`hard-briefs.json`, AI-07 E6): synthetic text, one fixed room each, split `hard`. Outside `briefs.json`, so
 * its hash freeze is untouched; hard cells never enter the score, train or validation (smoke checks, not statistics).
 */
const HardBriefSchema = BriefSchema.extend({
  id: z.string().regex(/^h\d$/),
  text: z.string().min(1).max(600),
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

export interface CellSpec { brief: EvalBrief | HardBrief; templateKey: RoomKey; repeat: number }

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

/** `hard`: each hard brief on its own room, `repeat` times (3 cells per repeat). */
export function hardCellSpecs(briefs: readonly HardBrief[], repeat: number): CellSpec[] {
  return briefs.flatMap((brief) => Array.from({ length: repeat }, (_, i) => ({ brief, templateKey: brief.room, repeat: i + 1 })));
}
