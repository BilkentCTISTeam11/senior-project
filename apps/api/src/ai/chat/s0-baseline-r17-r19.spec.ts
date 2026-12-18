import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PricedProduct } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductsService } from '../../catalog/products.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { DesignsService } from '../../rooms/designs.service';
import { ChatDesignTools } from './design-tools';

/**
 * RD S0 baseline, R17 / R18 / R19 at the chat seam (Renoda-AI/04-cases.csv, Turkish and English prompts): what the `propose_room_design`
 * card carries when the model has understood a budget request. The model's tool input is scripted (no provider call). Oracle: the result
 * the tool returns, which is what the editor receives. A cap is only ambiguous when the room already holds priced inventory, so every case
 * runs on a furnished design (two priced items, 73 800 TRY) and once on an explicit empty-room control. Older assertions of
 * room-design.spec.ts are untouched.
 */
const designId = '019a1122-1234-7123-8123-123456789abc';
const roomId = '019a1122-1234-7123-8123-123456789abe';
const SOFA = '019a1122-1234-7123-8123-0000000000a1';
const TV = '019a1122-1234-7123-8123-0000000000a2';
const decode = (content: string) => JSON.parse(content.split('\n')[1]!) as Record<string, unknown>;
const placed = (id: string, productId: string, x: number, z: number): PlacedItem => ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;
const pricedOf = (productId: string, name: string, price: number): PricedProduct => ({
  productId, name, price, currency: 'TRY', vendor: { id: 'v1', slug: 'v1', companyName: 'Vendor' }, variants: [],
});
/** `furnished`: two existing, priced items and a design cost of 73 800. Otherwise an empty design with cost 0. */
function setup(furnished: boolean) {
  const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]], ceilingHeight: 2.7 });
  const scene = furnished ? { ...emptyScene(roomId), items: [placed('ex-sofa', SOFA, 1, 2), placed('ex-tv', TV, 4, 0.4)] } : emptyScene(roomId);
  const priced = furnished ? new Map<string, PricedProduct>([[SOFA, pricedOf(SOFA, 'Kanepe', 58_900)], [TV, pricedOf(TV, 'TV Ünitesi', 14_900)]]) : new Map<string, PricedProduct>();
  const detail = { id: designId, roomId, version: 7, name: 'd', itemCount: scene.items.length, scene, cost: { total: furnished ? 73_800 : 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: new Map(), priced }) };
  const prisma = { room: { findFirst: vi.fn().mockResolvedValue({ id: roomId, name: 'Room', document }) } };
  return new ChatDesignTools(prisma as unknown as PrismaService, designs as unknown as DesignsService, {} as unknown as ProductsService);
}
const AMBIENT_CHAT_ENV = ['AI_CHAT_ROOM_DESIGN', 'AI_SEATING_GROUPS', 'AI_TARGETED_MOVE', 'AI_TARGETED_EXECUTOR', 'AI_ACTION_PLAN_EXECUTOR', 'AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION'] as const;
beforeEach(() => { for (const key of AMBIENT_CHAT_ENV) vi.stubEnv(key, ''); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { vi.restoreAllMocks(); });

const LANGS = ['tr', 'en'] as const;
/** 04-cases.csv prompt_tr / prompt_en. */
const PROMPT = {
  R17: { tr: 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.', en: 'Spend at most TRY 90,000 on new purchases only. Keep the floor.' },
  R18: { tr: "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.", en: 'Keep the whole room including retained furniture below or equal to TRY 90,000.' },
  R19: { tr: "Japandi olsun, 90 bin TL'yi geçme.", en: 'Make it Japandi, no more than TRY 90,000.' },
} as const;
const card = async (text: string, input: Record<string, unknown>, furnished = true) => {
  vi.stubEnv('AI_CHAT_ROOM_DESIGN', 'on');
  const result = await setup(furnished).execute('propose_room_design', { designId, ...input }, 'owner', undefined, { userTexts: [text] });
  return { result, placement: result.placement as Record<string, unknown> | undefined, data: decode(result.content) };
};
const BASIS_KEY = /scope|basis|kapsam|interpret|includes?Existing|newOnly/i;
/** A specific clarification signal: a typed answer that names the budget scope. Generic errors (invalid input, no text, not found) are not one. */
const GENERIC = /^(INVALID_TOOL_INPUT|NO_USER_TEXT|NOT_FOUND|UNKNOWN_TOOL)$/;
const asksAboutBudget = (data: Record<string, unknown>): boolean => {
  const code = typeof data.error === 'string' ? data.error : '';
  const text = JSON.stringify(data);
  return !GENERIC.test(code) && /(budget|bütçe|scope|basis|kapsam|clarif|existing|mevcut)/i.test(text) && (code !== '' || 'question' in data || 'clarify' in data || 'clarification' in data);
};

describe.each(LANGS)('R17 / R18 / R19 chat card for a capped whole-room request (%s)', (lang) => {
  it('control: the number the model passes is carried as budgetMaxTry and as a "Bütçe" line; the user words stay in the brief (furnished design)', async () => {
    const r17 = await card(PROMPT.R17[lang], { budgetMaxTry: 90000 });
    expect(r17.placement).toMatchObject({ kind: 'room_design', budgetMaxTry: 90000 });
    expect(r17.placement!.brief).toBe(`${PROMPT.R17[lang]}\nBütçe: en çok 90000 TL`);
    const r19 = await card(PROMPT.R19[lang], { style: 'japandi', budgetMaxTry: 90000 });
    expect(r19.placement).toMatchObject({ style: 'japandi', budgetMaxTry: 90000 });
    expect(r19.placement!.brief).toBe(`${PROMPT.R19[lang]}\nStil: japandi\nBütçe: en çok 90000 TL`);
  });

  it('control: when the model omits the number the cap survives only inside the user prose', async () => {
    const r = await card(PROMPT.R19[lang], { style: 'japandi' });
    expect(r.placement!.budgetMaxTry).toBeUndefined();
    expect(String(r.placement!.brief)).toMatch(/90/);
  });

  it('empty-room control: the card does not depend on the existing inventory at all (same card on an empty and on a furnished design)', async () => {
    const empty = await card(PROMPT.R17[lang], { budgetMaxTry: 90000 }, false);
    const full = await card(PROMPT.R17[lang], { budgetMaxTry: 90000 }, true);
    const strip = (p: Record<string, unknown> | undefined) => { const { designVersion: _v, ...rest } = p ?? {}; return rest; };
    expect(strip(empty.placement)).toEqual(strip(full.placement));
  });

  it('record: new-purchases cap (R17) and whole-room cap (R18) produce the same structured card; only the prose differs', async () => {
    const a = await card(PROMPT.R17[lang], { budgetMaxTry: 90000 });
    const b = await card(PROMPT.R18[lang], { budgetMaxTry: 90000 });
    const structured = (p: Record<string, unknown> | undefined) => { const { brief: _brief, ...rest } = p ?? {}; return rest; };
    expect(structured(a.placement)).toEqual(structured(b.placement));
  });

  it.fails('R19 gap: a furnished design with an unqualified cap is either asked about with a budget-specific signal or the card carries the interpretation (measured: a card with budgetMaxTry 90000, no basis key, no question)', async () => {
    const { data, placement } = await card(PROMPT.R19[lang], { style: 'japandi', budgetMaxTry: 90000 });
    const interpreted = placement !== undefined && Object.keys(placement).some((k) => BASIS_KEY.test(k));
    expect(asksAboutBudget(data) || interpreted).toBe(true);
  });
});

describe('R17 / R18 / R19 typed basis at the tool contract', () => {
  it('the tool schema has a closed list of inputs: designId, style, budgetMaxTry', () => {
    vi.stubEnv('AI_CHAT_ROOM_DESIGN', 'on');
    const tool = setup(true).definitions.find((d) => d.name === 'propose_room_design')!;
    expect(Object.keys((tool.input_schema as { properties: object }).properties).sort()).toEqual(['budgetMaxTry', 'designId', 'style']);
    // the description tells the model to pass a "maximum total budget": R17's "new purchases only" has no home
    expect(tool.description).toMatch(/maximum total budget/);
  });
  it.fails('R17 vs R18 gap: the tool input has a typed field for what the cap covers (measured: no such property in the schema)', () => {
    vi.stubEnv('AI_CHAT_ROOM_DESIGN', 'on');
    const tool = setup(true).definitions.find((d) => d.name === 'propose_room_design')!;
    expect(Object.keys((tool.input_schema as { properties: object }).properties).some((k) => BASIS_KEY.test(k))).toBe(true);
  });
  it('the guard for a clarification answer does not accept generic errors', () => {
    expect(asksAboutBudget({ error: 'INVALID_TOOL_INPUT', fields: ['budgetMaxTry'] })).toBe(false);
    expect(asksAboutBudget({ error: 'BUDGET_SCOPE_UNCLEAR', question: 'Does 90 000 TL include existing furniture?' })).toBe(true);
  });
});
