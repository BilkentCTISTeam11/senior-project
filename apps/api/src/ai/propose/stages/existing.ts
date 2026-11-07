import type { RoomDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { providerSchema } from '../../provider-schema';
import type { ProposeMode } from '../propose.types';
import { roomSummary, serverZones } from '../room-summary';
import { designerNoteText } from '../sanitize';
import { CATEGORY_SLUGS, categoryNameTr } from '../vocabulary';
import { UNTRUSTED_CLAUSE, twoBlockMessage } from './common';

/**
 * AI-20a: one best-effort call after the finished proposal that may suggest changes to the room's EXISTING items (move, swap,
 * remove). The model only states intent; code validates every suggestion (`existing-suggestions.ts`) and the user approves each
 * one separately in the review (off by default). Optional by construction, like the AI-15 notes.
 */
export const SUGGESTION_ACTIONS = ['MOVE', 'SWAP', 'REMOVE'] as const;
export type SuggestionAction = (typeof SUGGESTION_ACTIONS)[number];
export const SUGGESTION_REASONS = ['STYLE', 'COLOUR', 'SIZE', 'FLOW', 'FUNCTION', 'DUPLICATE'] as const;
export type SuggestionReason = (typeof SUGGESTION_REASONS)[number];
/** The nine fixed server zone ids (`serverZones`); a zone the room lacks is dropped by code. */
export const ZONE_IDS = ['z-left', 'z-right', 'z-top', 'z-bottom', 'z-nw', 'z-ne', 'z-sw', 'z-se', 'z-centre'] as const;
export const SUGGESTION_NOTE_MAX = 120;

/**
 * Provider shape: static (no per-request enum), 0 optional properties, 3 union-typed (nullable) parameters, no bounds. Aliases,
 * walls and the allowed action per item are checked by {@link existingParser}, which drops a bad entry instead of failing.
 */
export const ExistingShape = z.object({
  suggestions: z.array(z.object({
    item: z.string(),
    action: z.enum(SUGGESTION_ACTIONS),
    reason: z.enum(SUGGESTION_REASONS),
    note: z.string(),
    toWall: z.number().int().nullable(),
    toZone: z.enum(ZONE_IDS).nullable(),
    swapCategory: z.enum(CATEGORY_SLUGS).nullable(),
  }).strict()),
}).strict();
export const existingProvider = providerSchema(ExistingShape);

/** One model suggestion that passed the parser (alias known, action allowed for that item, MOVE target given, one per item). */
export interface SuggestionIntent {
  alias: string;
  action: SuggestionAction;
  reason: SuggestionReason;
  note: string | null;
  toWall: number | null;
  toZone: string | null;
  swapCategory: string | null;
}
export interface ExistingParse { intents: SuggestionIntent[]; dropped: number }

/**
 * The `parse` of the call: the shape must hold (else no suggestions); every entry is then checked against the eligible rows
 * (`allowed`: alias -> actions) and the room (`wallCount`, `zones`); a failing entry is dropped and counted, never the whole answer.
 */
export function existingParser(allowed: ReadonlyMap<string, readonly SuggestionAction[]>, wallCount: number, zones: ReadonlySet<string>) {
  return (json: unknown): ExistingParse => {
    const out = ExistingShape.parse(json);
    const seen = new Set<string>();
    const intents: SuggestionIntent[] = [];
    let dropped = 0;
    for (const s of out.suggestions) {
      const actions = allowed.get(s.item);
      const wall = s.toWall !== null && Number.isInteger(s.toWall) && s.toWall >= 0 && s.toWall < wallCount ? s.toWall : null;
      const zone = s.toZone !== null && zones.has(s.toZone) ? s.toZone : null;
      if (!actions || !actions.includes(s.action) || seen.has(s.item) || (s.action === 'MOVE' && wall === null && zone === null)) {
        dropped += 1;
        continue;
      }
      seen.add(s.item);
      intents.push({
        alias: s.item, action: s.action, reason: s.reason, note: designerNoteText(s.note, SUGGESTION_NOTE_MAX),
        toWall: s.action === 'MOVE' ? wall : null, toZone: s.action === 'MOVE' ? zone : null,
        swapCategory: s.action === 'SWAP' ? s.swapCategory : null,
      });
    }
    return { intents, dropped };
  };
}

export const existingPrefix = [
  'You are an interior architect reviewing the EXISTING items of a room after new items were already designed around them.',
  'You may suggest changes to existing items only; the user approves each suggestion separately, and nothing changes without that.',
  'Return ONE JSON object that matches the output schema: {"suggestions":[...]}.',
  'Rules:',
  '- Suggest only what clearly improves this room for the brief (style, colours, size, circulation, function, duplicates). Most rooms need few or no suggestions; return {"suggestions":[]} when nothing is clearly better.',
  '- "item" is an alias from "existing" (e1, e2, ...). At most one suggestion per item. Use only an action listed in that item\'s "actions".',
  '- MOVE: the item is moved by the server to "toWall" (a wall index from "room.walls") or into "toZone" (a zone id from "zones"); give at least one. Suggest a move only when the current place clearly hurts circulation, a door, a window or the arrangement with the new items.',
  '- SWAP: the server picks a catalogue product to replace the item, of "swapCategory" (null = the same category). Keep the item\'s role: a sofa for a sofa, a table for a table. Suggest a swap when the item clearly clashes with the style or colours, or its size does not fit.',
  '- REMOVE: for a duplicate, an item that blocks circulation, or one that clearly does not belong in this room type or style.',
  '- The new items were already placed around every existing item: suggest, do not plan new items, and never suggest moving an item into the space of a new item.',
  '- "reason" is the main reason. "note" is one short sentence (at most 120 characters) for the user in the language of "language" (tr = Turkish, en = English), about this item in plain words: never aliases, wall numbers, zone ids, codes, prices, money, product names, brands or links.',
  '- When "budgetLeftTry" is given, a swap must not need more money than that; prefer suggestions that cost nothing (move, remove).',
  UNTRUSTED_CLAUSE,
].join('\n');

export interface ExistingRow {
  alias: string;
  category: string;
  anchor: string;
  wall?: number;
  centreM: number[];
  sizeM?: number[];
  actions: readonly SuggestionAction[];
}

export interface ExistingMessageInput {
  mode: ProposeMode;
  /** The language of the notes (the UI language, as for the AI-15 notes). */
  locale: 'tr' | 'en';
  room: RoomDocument;
  /** Parsed brief fields only (never the user's text). */
  brief: { roomType: string; style: readonly string[]; palette: { tone: string; warmth: string; accents: readonly string[] } } | null;
  existing: readonly ExistingRow[];
  /** The new items of the proposal (no ids). */
  newItems: readonly { category: string; wall?: number; centreM: number[]; sizeM?: number[] }[];
  /** `band.max - addedTotal`, or null without a band. */
  budgetLeftTry: number | null;
}

/** AI-20a: typical input tokens for the runner's worst-case check (~60 tokens per item row). */
export const existingTypicalInputTokens = (rows: number): number => Math.min(6000, 2000 + 60 * rows);
/**
 * AI-20a: no suggestion cap (owner); the output cap grows with the eligible rows. Architect review: ~120 tokens a suggestion (a
 * 120-character Turkish note is 45-60 tokens plus ~45 of JSON fields); a truncated answer would lose every suggestion.
 */
export const existingMaxTokens = (eligible: number): number => Math.min(4096, Math.max(768, 256 + 120 * eligible));

/** Block 1: server values and closed vocabularies only; block 2: the style tags (they may come from the catalogue). */
export function existingMessage(input: ExistingMessageInput) {
  const summary = roomSummary(input.room, { plan: true });
  const walls = summary.walls.map(({ compass: _compass, ...w }) => w);
  return twoBlockMessage(
    {
      task: 'existing-suggestions', language: input.locale, mode: input.mode,
      ...(input.brief ? { roomType: input.brief.roomType, palette: { tone: input.brief.palette.tone, warmth: input.brief.palette.warmth, accents: [...input.brief.palette.accents] } } : {}),
      room: { ...summary, walls },
      zones: serverZones(input.room).map((z) => ({ id: z.id, rect: z.polygon })),
      existing: input.existing.map((r) => ({ ...r, category: r.category, name: categoryNameTr(r.category), actions: [...r.actions] })),
      newItems: input.newItems.map((n) => ({ ...n, name: categoryNameTr(n.category) })),
      ...(input.budgetLeftTry !== null ? { budgetLeftTry: Math.max(0, Math.round(input.budgetLeftTry)) } : {}),
    },
    { style: [...(input.brief?.style ?? [])] },
  );
}
