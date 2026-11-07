import { itemDims, pointInPolygon, type ProductDims } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { providerSchema } from '../../provider-schema';
import { NOTE_KINDS, NOTE_MAX_CHARS, type NoteKind, type ProposalCore, type ProposeMode, type UnplacedCode } from '../propose.types';
import { roomSummary, serverZones } from '../room-summary';
import { designerNoteText } from '../sanitize';
import { CATEGORY_SLUGS, categoryNameTr } from '../vocabulary';
import { UNTRUSTED_CLAUSE, twoBlockMessage } from './common';

/**
 * AI-15: up to three short, room-specific "designer notes" written after the proposal is finished. Optional by construction: the
 * pipeline asks for them once, best effort, and ships the proposal without them on any failure.
 */
export const NOTE_LOCALES = ['tr', 'en'] as const;
export type NoteLocale = (typeof NOTE_LOCALES)[number];
export interface DesignerNote { kind: NoteKind; text: string }

/** At most this many notes reach the response; the contract (`CONTRACT_MAX_NOTES`) allows one more for a later server-made kind. */
export const MAX_NOTES = 3;

/**
 * The provider shape: no optional property, no union, no bounds (measured Haiku limits). The count, the length and the kinds a mode
 * may get are enforced in {@link notesParser}, which truncates instead of rejecting.
 */
export const NotesShape = z.object({
  notes: z.array(z.object({ kind: z.enum(NOTE_KINDS), text: z.string() }).strict()),
}).strict();
export const notesProvider = providerSchema(NotesShape);

const fold = (text: string): string => text.normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();

/**
 * The `parse` of the notes call: the shape must hold (else the call is an invalid output and the proposal ships without notes);
 * then every note is sanitised (`designerNoteText`: contact-like text, currency amounts, ids and aliases drop it; too long is cut at
 * a word), PICK_ONLY loses LAYOUT notes, duplicates and a second IDEA go, and the first three remain.
 */
export function notesParser(mode: ProposeMode): (json: unknown) => DesignerNote[] {
  return (json) => {
    const out = NotesShape.parse(json);
    const seen = new Set<string>();
    const notes: DesignerNote[] = [];
    for (const note of out.notes) {
      if (mode === 'PICK_ONLY' && note.kind === 'LAYOUT') continue;
      if (note.kind === 'IDEA' && notes.some((n) => n.kind === 'IDEA')) continue;
      const text = designerNoteText(note.text, NOTE_MAX_CHARS);
      if (text === null) continue;
      const key = fold(text);
      if (seen.has(key)) continue;
      seen.add(key);
      notes.push({ kind: note.kind, text });
      if (notes.length >= MAX_NOTES) break;
    }
    return notes;
  };
}

export const notesPrefix = [
  'You are an interior architect adding short designer notes to a room design that is ALREADY finished. You do not change the design.',
  'Return ONE JSON object that matches the output schema: {"notes":[{"kind","text"}]} with 0 to 3 notes.',
  'Rules:',
  '- Every note is about THIS room and THIS design only: concrete, specific and useful, one sentence of at most 140 characters, written in the language of "language" (tr = Turkish, en = English).',
  '- COLOR_LIGHT: colour, finish or lighting advice from the palette, the finishes, the lighting preset and the number, size and walls of the windows. Never claim a compass direction, orientation, sun or amount of daylight (north-facing, morning sun): the plan has no real heading.',
  '- LAYOUT: circulation, clearances and how the placed items relate to the doors, the windows and each other; lengths in cm or m are fine. Only when "mode" places items; never for PICK_ONLY.',
  '- IDEA: at most one optional addition that suits the room type: a category from "catalogueCategories" that the room does not have yet, or a free action (rearranging, decluttering, a plant you already own). Write the category in plain lower-case words inside the sentence (never the word "category" or "kategori"). Name categories, never products, brands or shops. Never suggest anything in front of a window or a door.',
  '- Refer to walls, items and openings in plain words (the window wall, the sofa, the entrance door), never by wall numbers, aliases (a1, o2, s3), zone ids or codes in capital letters.',
  '- Mention only items, finishes and openings that are listed; never assume an item that is not there (no lamps unless a lamp is listed). You may recommend clearances (keep 90 cm free), but never state a measured distance between items.',
  '- Never mention prices, money, budgets, product names, brands, links or contact details. Do not just repeat what the design already does.',
  '- Return {"notes":[]} when you have nothing useful to add.',
  UNTRUSTED_CLAUSE,
].join('\n');

const r2 = (n: number): number => Math.round(n * 100) / 100;
/** Most specific zone first, so an item reads "z-centre" or a quadrant before a half. */
const ZONE_ORDER = ['z-centre', 'z-nw', 'z-ne', 'z-sw', 'z-se', 'z-left', 'z-right', 'z-top', 'z-bottom'];
const ZONE_WORDS: Record<string, string> = {
  'z-centre': 'centre', 'z-nw': 'top-left', 'z-ne': 'top-right', 'z-sw': 'bottom-left', 'z-se': 'bottom-right',
  'z-left': 'left', 'z-right': 'right', 'z-top': 'top', 'z-bottom': 'bottom',
};

/** The lighting preset in plain words, so no enum code can reach a note. */
const LIGHTING_WORDS: Record<string, string> = {
  DAYLIGHT: 'neutral daylight-white light', WARM_EVENING: 'warm evening light', COOL_WHITE: 'cool white light', DIM: 'dim light',
};

/**
 * AI-16 F5: why an item is not in the design, in plain words. An enum code would invite the model to echo it (the sanitiser then
 * drops the whole note); every `UnplacedCode` has a phrase, an unknown one reads "not added".
 */
export const UNPLACED_WORDS: Readonly<Record<UnplacedCode, string>> = {
  INVALID_RELATION: 'its placement could not be read', UNKNOWN_PRODUCT: 'product no longer available', ANCHOR_NOT_ALLOWED: 'cannot be mounted there',
  FIXED_ITEM: 'an existing item is in the way', DEPENDENCY_UNPLACED: 'the item it goes with was not placed', DEPENDENCY_CYCLE: 'its placement could not be resolved',
  NO_SUPPORT: 'nothing to stand on', NO_WINDOW: 'no free window', NO_WALL: 'no free wall', NO_FIT: 'no room left for it', BLOCKED: 'no room left for it',
  WALKWAY_BLOCKED: 'it would block a walkway', SEARCH_LIMIT: 'no room left for it', BASELINE_BLOCKED: 'the room is already blocked there',
  NO_MATCH: 'no suitable product found', NO_USABLE_ASSET: 'no suitable product found', NOT_SELECTED: 'not chosen for this design',
  OVER_BUDGET: 'over the budget', STALE_PRODUCT: 'product no longer available', QUOTA_ITEMS: 'over the item limit', WINDOW_FULL: 'the window already has a curtain',
  TOO_MANY_SLOTS: 'too many different items asked', ROOM_FULL: 'the room is full', BED_HAS_HEADBOARD: 'the bed has its own headboard',
  ONE_CURTAIN_PER_WINDOW: 'one curtain per window',
  HOST_MISSING: 'no counter or bar table for the bar stools',
};

export interface NotesInput {
  mode: ProposeMode;
  locale: NoteLocale;
  room: RoomDocument;
  core: ProposalCore;
  /** Parsed brief fields only (never the user's text); null for PLACE_ONLY. */
  brief: { roomType: string; style: readonly string[]; palette: { tone: string; warmth: string; accents: readonly string[] } } | null;
  /** Category per product id of the finished scene (the final evaluation's dims). */
  dims: ReadonlyMap<string, Pick<ProductDims, 'categorySlug' | 'width' | 'depth' | 'height'>>;
  /** Colour tags of the chosen finishes (vendor data, untrusted). */
  finishColours: { floor: readonly string[]; wall: readonly string[] };
  /** Catalogue categories that have at least one live product. */
  catalogueCategories: readonly string[];
}

/**
 * Block 1: server-made values only (room numbers, closed-vocabulary categories, codes). Block 2: the style tags (they may come
 * from the catalogue) and the finishes' colour tags. The user's brief text is never part of this prompt (review item 7).
 */
/** AI-17 (rev 2 item 6): the notes see up to this many scene items (was 40; a 50-item proposal plus existing items fits). */
export const NOTES_MAX_ITEMS = 64;

/** AI-17: the notes call's typical input for the runner's worst-case check grows with the item rows it carries (~40 tokens each). */
export const notesTypicalInputTokens = (sceneItems: number): number => Math.min(4800, Math.max(2000, 1200 + 40 * Math.min(sceneItems, NOTES_MAX_ITEMS)));

export function notesMessage(input: NotesInput) {
  const { core, room } = input;
  const summary = roomSummary(room, { plan: true });
  // The compass is a plan convention, not a heading (AI-14 D2): it never reaches this prompt, so no note can claim daylight.
  const walls = summary.walls.map(({ compass: _compass, ...w }) => w);
  const zones = serverZones(room);
  const zoneOf = (x: number, z: number): string | null => {
    for (const id of ZONE_ORDER) {
      const zone = zones.find((zn) => zn.id === id);
      if (zone && pointInPolygon([x, z], zone.polygon)) return ZONE_WORDS[id]!;
    }
    return null;
  };
  const aiIds = new Set(core.aiItemIds);
  const items = core.scene.items.slice(0, NOTES_MAX_ITEMS).map((item) => {
    const d = itemDims(item, input.dims);
    const zone = zoneOf(item.position.x, item.position.z);
    return {
      category: d?.categorySlug ? categoryNameTr(d.categorySlug) : 'item',
      new: aiIds.has(item.id),
      ...(item.wallIndex !== undefined ? { wall: item.wallIndex } : {}),
      ...(zone ? { area: zone } : {}),
      centreM: [r2(item.position.x), r2(item.position.z)],
      ...(d ? { sizeM: [r2(d.width), r2(d.depth), r2(d.height)] } : {}),
    };
  });
  const finishes = core.slots.filter((s) => s.status === 'FINISH').map((s) => ({
    category: categoryNameTr(s.category),
    target: s.target?.openingId ? 'opening' : s.target?.accentWallIndex !== undefined ? `accent wall ${s.target.accentWallIndex}` : (s.target?.surfaceTarget ?? 'surface').toLowerCase(),
  }));
  const unplaced = [...new Map(core.unplaced.map((u) => [`${u.category}|${u.reason}`, { category: categoryNameTr(u.category), reason: UNPLACED_WORDS[u.reason] ?? 'not added' }])).values()].slice(0, 12);
  const present = new Set([...core.slots.filter((s) => s.status !== 'UNPLACED').map((s) => s.category), ...[...input.dims.values()].flatMap((d) => (d.categorySlug ? [d.categorySlug] : []))]);
  const allowed = new Set<string>(CATEGORY_SLUGS);
  const catalogue = input.catalogueCategories.filter((slug) => allowed.has(slug) && !present.has(slug)).map(categoryNameTr).slice(0, 60);
  return twoBlockMessage(
    {
      task: 'designer-notes', language: input.locale, mode: input.mode,
      ...(input.brief ? { roomType: input.brief.roomType, palette: { tone: input.brief.palette.tone, warmth: input.brief.palette.warmth, accents: [...input.brief.palette.accents] } } : {}),
      room: { ...summary, walls },
      lighting: LIGHTING_WORDS[core.scene.lighting.preset] ?? 'standard light',
      finishes, items, unplaced, catalogueCategories: catalogue,
    },
    {
      style: [...(input.brief?.style ?? [])],
      finishColours: { floor: [...input.finishColours.floor], wall: [...input.finishColours.wall] },
    },
  );
}
