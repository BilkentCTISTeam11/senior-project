import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import type { ProductsService } from '../../catalog/products.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { DesignsService } from '../../rooms/designs.service';
import { ChatDesignTools } from './design-tools';

/**
 * RD S0 baseline, R17 / R18 / R19 at the chat seam (Renoda-AI/04-cases.csv): what the `propose_room_design` card carries when the model
 * has understood a budget request. The model's tool input is scripted (no provider call). Oracle: the placement the tool returns, which is
 * what the editor receives. Older assertions of room-design.spec.ts are untouched.
 */
const designId = '019a1122-1234-7123-8123-123456789abc';
const roomId = '019a1122-1234-7123-8123-123456789abe';
const decode = (content: string) => JSON.parse(content.split('\n')[1]!) as Record<string, unknown>;
function setup() {
  const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7 });
  const detail = { id: designId, roomId, version: 7, name: 'd', itemCount: 0, scene: emptyScene(roomId), cost: { total: 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: new Map(), priced: new Map() }) };
  const prisma = { room: { findFirst: vi.fn().mockResolvedValue({ id: roomId, name: 'Room', document }) } };
  return new ChatDesignTools(prisma as unknown as PrismaService, designs as unknown as DesignsService, {} as unknown as ProductsService);
}
afterEach(() => { delete process.env.AI_CHAT_ROOM_DESIGN; });

const R17 = 'Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru.';
const R18 = "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin.";
const R19 = "Japandi olsun, 90 bin TL'yi geçme.";
const card = async (text: string, input: Record<string, unknown>) => {
  process.env.AI_CHAT_ROOM_DESIGN = 'on';
  const result = await setup().execute('propose_room_design', { designId, ...input }, 'owner', undefined, { userTexts: [text] });
  return { result, placement: result.placement as Record<string, unknown> };
};
const BASIS_KEY = /scope|basis|kapsam|interpret|includes?Existing|newOnly/i;

describe('R17 / R18 / R19 chat card for a capped whole-room request', () => {
  it('control: the number the model passes is carried as budgetMaxTry and as a "Bütçe" line; the user words (including "Zemini koru") stay in the brief', async () => {
    const r17 = await card(R17, { budgetMaxTry: 90000 });
    expect(r17.placement).toMatchObject({ kind: 'room_design', budgetMaxTry: 90000 });
    expect(r17.placement.brief).toBe(`${R17}\nBütçe: en çok 90000 TL`);
    const r19 = await card(R19, { style: 'japandi', budgetMaxTry: 90000 });
    expect(r19.placement).toMatchObject({ style: 'japandi', budgetMaxTry: 90000 });
    expect(r19.placement.brief).toBe(`${R19}\nStil: japandi\nBütçe: en çok 90000 TL`);
  });

  it('control: when the model omits the number the cap survives only inside the user prose (measured: no budgetMaxTry, no priceable field)', async () => {
    const r = await card(R19, { style: 'japandi' });
    expect(r.placement.budgetMaxTry).toBeUndefined();
    expect(r.placement.brief).toContain("90 bin TL'yi geçme");
  });

  it('record: the "Bütçe: en çok N TL" line is the same text for a new-purchases cap (R17) and a whole-room cap (R18)', async () => {
    const a = await card(R17, { budgetMaxTry: 90000 });
    const b = await card(R18, { budgetMaxTry: 90000 });
    const line = (p: Record<string, unknown>) => String(p.brief).split('\n').at(-1);
    expect(line(a.placement)).toBe(line(b.placement));
    const structured = (p: Record<string, unknown>) => { const { brief: _brief, ...rest } = p; return rest; };
    expect(structured(a.placement)).toEqual(structured(b.placement));
  });

  it.fails('R17 vs R18 gap: new-purchases-only and whole-room caps are different structured card fields (measured: identical apart from prose)', async () => {
    const a = await card(R17, { budgetMaxTry: 90000 });
    const b = await card(R18, { budgetMaxTry: 90000 });
    const structured = (p: Record<string, unknown>) => { const { brief: _brief, ...rest } = p; return rest; };
    expect(structured(a.placement)).not.toEqual(structured(b.placement));
  });

  it.fails('R19 gap: an unqualified cap is either asked about before the card or the card shows the interpretation (measured: a card with budgetMaxTry 90000, no basis key, no question)', async () => {
    const { result, placement } = await card(R19, { style: 'japandi', budgetMaxTry: 90000 });
    const asked = result.is_error === true || 'question' in decode(result.content) || 'clarify' in decode(result.content);
    const interpreted = Object.keys(placement).some((k) => BASIS_KEY.test(k));
    expect(asked || interpreted).toBe(true);
  });

  it('the tool schema has a closed list of inputs: designId, style, budgetMaxTry (no basis parameter)', () => {
    process.env.AI_CHAT_ROOM_DESIGN = 'on';
    const tool = setup().definitions.find((d) => d.name === 'propose_room_design')!;
    expect(Object.keys((tool.input_schema as { properties: object }).properties).sort()).toEqual(['budgetMaxTry', 'designId', 'style']);
    // the description tells the model to pass a "maximum total budget": R17's "new purchases only" has no home
    expect(tool.description).toMatch(/maximum total budget/);
  });
});
