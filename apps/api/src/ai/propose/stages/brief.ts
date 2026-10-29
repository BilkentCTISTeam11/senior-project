import { z } from 'zod';
import { LightingPresetSchema } from '@keyif/scene-schema';
import { providerSchema, type ProviderSchema } from '../../provider-schema';
import { CATEGORY_SLUGS, CATEGORY_TREE, COLOUR_VOCABULARY, DEFAULT_STYLE_VOCABULARY, ROOM_TYPES, SURFACE_CATEGORIES, categoryNameTr } from '../vocabulary';
import { UNTRUSTED_CLAUSE, twoBlockMessage } from './common';

const S = z.number().min(0).max(1); // bounds are stripped for the provider; zod and the server clamp enforce them

export const BriefSlotSchema = z.object({
  category: z.enum(CATEGORY_SLUGS),
  surfaceTarget: z.enum(['NONE', 'FLOOR', 'WALL', 'ACCENT_WALL', 'CEILING']),
  count: z.literal([1, 2, 3, 4, 5, 6, 7, 8]),
  priority: z.literal([1, 2, 3, 4, 5]),
  mustHave: z.boolean(),
}).strict();

export function makeBriefSchema(styles: readonly [string, ...string[]]) {
  return z.object({
    roomType: z.enum(ROOM_TYPES),
    style: z.array(z.enum(styles)).min(1).max(3),
    palette: z.object({
      tone: z.enum(['LIGHT', 'MID', 'DARK']),
      warmth: z.enum(['WARM', 'NEUTRAL', 'COOL']),
      accents: z.array(z.enum(COLOUR_VOCABULARY)).max(3),
    }).strict(),
    lighting: LightingPresetSchema,
    baseboard: z.boolean(),
    budgetShare: z.object({
      floor: S, wall: S, ceiling: S, openings: S, lighting: S, furniture: S, appliance: S, textile: S,
    }).strict(),
    slots: z.array(BriefSlotSchema).min(1).max(20),
    summary: z.string().min(1).max(200),
  }).strict();
}
export type Brief = z.infer<ReturnType<typeof makeBriefSchema>>;
export type BriefSlot = z.infer<typeof BriefSlotSchema>;

export const sortedStyles = (styles: readonly string[]): [string, ...string[]] => {
  const unique = [...new Set(styles.filter((s) => s.trim() !== ''))].sort();
  return (unique.length ? unique : [...DEFAULT_STYLE_VOCABULARY]) as [string, ...string[]];
};

const providerCache = new Map<string, { zod: ReturnType<typeof makeBriefSchema>; provider: ProviderSchema }>();
export function briefStage(styles: readonly string[]) {
  const list = sortedStyles(styles);
  const key = list.join('\u0000');
  let hit = providerCache.get(key);
  if (!hit) {
    const zod = makeBriefSchema(list);
    hit = { zod, provider: providerSchema(zod) };
    if (providerCache.size > 8) providerCache.clear();
    providerCache.set(key, hit);
  }
  return { ...hit, styles: list };
}

const categoryLines = (): string =>
  CATEGORY_SLUGS.map((slug) => {
    const kind = slug in SURFACE_CATEGORIES ? `surface:${SURFACE_CATEGORIES[slug]!.join('/')}` : 'object';
    return `${slug} — ${categoryNameTr(slug)} — ${kind} — ${CATEGORY_TREE[slug]?.[0] ?? ''}`;
  }).join('\n');

const EXAMPLE = JSON.stringify({
  roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.08, ceiling: 0.02, openings: 0.05, lighting: 0.1, furniture: 0.5, appliance: 0, textile: 0.15 },
  slots: [
    { category: 'kanepe', surfaceTarget: 'NONE', count: 1, priority: 5, mustHave: true },
    { category: 'hali', surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false },
    { category: 'parke', surfaceTarget: 'FLOOR', count: 1, priority: 4, mustHave: false },
  ],
  summary: 'Açık tonlarda, sakin ve modern bir salon.',
});

/** Stable system prefix: byte-identical across users and proposals for the same style list (cached by the provider). */
export function briefPrefix(styles: readonly string[]): string {
  return [
    'You are the interior-design planner of a Turkish furniture marketplace. You PLAN what a room needs; you never pick products, ids, prices or coordinates.',
    'Return ONE JSON object that matches the output schema.',
    'Rules:',
    '- Choose categories only from the CATEGORIES list, and only categories that make sense for the room and the brief. Never plan a category the user already has in the room ("existing") or has pinned ("pinned").',
    '- "count" is the number of identical items (1 to 8). "priority" is 1 to 5, 5 = essential. "mustHave" marks what the room cannot do without.',
    '- Use surfaceTarget "NONE" for everything that is not a surface (floor, wall, ceiling finish). Surface categories are marked "surface:" with the targets they can serve; ACCENT_WALL paints or papers one wall.',
    '- Door and window categories (kapi, pencere) are planned once; the server expands them to the room\'s openings.',
    '- Keep "slots" to what the price band can fund; fewer, better choices beat a long list. Never exceed maxNewItems object items in total.',
    '- Set "baseboard" true unless the style is rustic or industrial-bare. "lighting" must fit the mood.',
    '- budgetShare gives the fraction of the price band for each layer; the fractions should sum to about 1.',
    '- Write "summary" as one Turkish sentence for display.',
    '- Modes: FULL_ROOM plans finishes and furnishing, PICK_ONLY plans the same but nothing will be placed.',
    UNTRUSTED_CLAUSE,
    'STYLES (choose 1 to 3): ' + styles.join(', '),
    'COLOURS (accents, at most 3): ' + COLOUR_VOCABULARY.join(', '),
    'ROOM TYPES: ' + ROOM_TYPES.join(', '),
    'CATEGORIES (slug — Turkish name — kind — group):',
    categoryLines(),
    'EXAMPLE OUTPUT:',
    EXAMPLE,
  ].join('\n');
}

export interface BriefMessageInput {
  mode: string;
  priceBand: { min: number; max: number };
  maxNewItems: number | null;
  room: unknown;
  existing: unknown[];
  pinned: { category: string; name: string; priceTry: number }[];
  brief: string;
}

/** Block 1 holds only server values; the user's brief and vendor product names (pinned) are untrusted block 2. */
export function briefMessage(input: BriefMessageInput) {
  return twoBlockMessage(
    { task: 'plan', mode: input.mode, priceBandTry: input.priceBand, maxNewItems: input.maxNewItems, room: input.room, existing: input.existing },
    { brief: input.brief, pinned: input.pinned },
  );
}
