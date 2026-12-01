import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LayoutContext } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomDocument, type SceneDocument, type PlacedItem, emptyScene } from '@keyif/scene-schema';
import type { AiRequest } from '../../src/ai/ai.types';
import { World, uuid, type WorldProduct } from '../../src/ai/propose/__fixtures__/world';
import type { Brief } from '../../src/ai/propose/stages/brief';
import { deserialiseLayoutInput, type SerialisedLayoutInput } from '../../src/ai/propose/layout-capture-serialise';
import { captureSafe } from '../../src/ai/propose/proposal-trace';

export const REPO = resolve(__dirname, '../../../..');
interface CopiedProduct { source: string; category: string; name: string; price: number; priceSynthetic?: boolean; width: number; depth: number; height: number; anchor: PlacedItem['anchor']; allowed?: PlacedItem['anchor'][]; carriesItems?: boolean; fixtureType: NonNullable<WorldProduct['fixtureType']> }
export const catalogue = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/catalogue.json'), 'utf8')) as Record<string, CopiedProduct>;
export interface BenchItem { id: string; productKey: string; position: PlacedItem['position']; rotationY: number; parentItemId?: string }
export interface BenchScene {
  id: string; flow: 'A' | 'B'; roomType: Brief['roomType']; room: RoomDocument; items: BenchItem[]; fixed: BenchItem[]; pins: string[];
  balconyOpeningIds: string[]; expectedReference: { source: string; poses: Record<string, [number, number, number]> } | null;
  script: string; expectedFailure: boolean; scriptedReplies?: Record<string, unknown[]>;
  /** A chat "place" card: PLACE_ONLY, nothing moved, the items are pinned products (the real mode of `place` cards). Only flow B scenes set it; absent = FULL_ROOM as before. */
  placeOnly?: true;
  /** AI-31: the room context the API would resolve from the home (kitchen door, hallway link...). Absent = none. */
  context?: LayoutContext;
  /** AI-31: set by the loader on scenes from `fixtures/scenes-heldout.json`; they are reported separately and never used for tuning. */
  heldout?: true;
}
function readScenes(file: string, heldout: boolean): BenchScene[] {
  const scenes = JSON.parse(readFileSync(resolve(__dirname, file), 'utf8')) as BenchScene[];
  for (const scene of scenes) {
    scene.room = RoomDocumentSchema.parse(scene.room);
    for (const item of [...scene.items, ...scene.fixed]) if (!catalogue[item.productKey]) throw new Error(`Unknown fixture product: ${item.productKey}`);
    if (heldout) scene.heldout = true;
  }
  return scenes;
}
/** True when the held-out scenes are wanted: `BENCH_HELDOUT=1` (the runner's `--heldout` flag sets it). */
export const heldoutRequested = (env: NodeJS.ProcessEnv = process.env) => env.BENCH_HELDOUT === '1';
/** The held-out set (AI-31 section 8), always loaded from its own fixture file. */
export function loadHeldoutScenes(): BenchScene[] { return readScenes('fixtures/scenes-heldout.json', true); }
/** The benchmark scenes. Held-out scenes are appended only with `{ heldout: true }` or env `BENCH_HELDOUT=1`; default excludes them. */
export function loadScenes(options: { heldout?: boolean } = {}): BenchScene[] {
  const scenes = readScenes('fixtures/scenes.json', false);
  return (options.heldout ?? heldoutRequested()) ? [...scenes, ...loadHeldoutScenes()] : scenes;
}

export function worldFor(scene: BenchScene) {
  const world = new World(scene.room);
  const products: WorldProduct[] = Object.entries(catalogue).map(([key, p]) => ({ id: key, name: key, category: p.category, kind: 'OBJECT', price: p.price,
    dims: [p.width, p.depth, p.height], anchor: p.anchor, allowed: p.allowed ?? [p.anchor], fixtureType: p.fixtureType, assetVersion: 1, tags: { style: ['modern'], colour: [], material: [] } }));
  world.products.splice(0, world.products.length, ...products);
  world.byId.clear();
  for (const p of products) world.byId.set(p.id, p);
  const original = world.catalog.catalogForProductIds;
  world.catalog.catalogForProductIds = async (ids) => {
    const catalog = await original(ids);
    for (const [key, dims] of catalog.dims) if (catalogue[key]?.carriesItems) dims.carriesItems = true;
    return catalog;
  };
  const candidatesFor = world.candidates.candidatesFor;
  world.candidates.candidatesFor = async (slot, ctx) => {
    const out = await candidatesFor(slot, ctx);
    const allowed = new Set(scene.items.map((i) => i.productKey));
    return { ...out, candidates: out.candidates.filter((p) => allowed.has(p.id)) };
  };
  const item = (i: BenchItem): PlacedItem => ({ id: i.id, productId: i.productKey, position: i.position, rotationY: i.rotationY,
    anchor: catalogue[i.productKey]!.anchor, origin: 'MANUAL', variantId: null, assetVersion: 1, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) });
  const working: SceneDocument = { ...emptyScene(uuid(1)), items: [...scene.fixed, ...(scene.flow === 'A' ? scene.items : [])].map(item) };
  return { world, working };
}

function trusted(request: AiRequest<unknown>): Record<string, unknown> {
  const block = request.messages[0]!.content[0]!;
  if (block.type !== 'text') throw new Error('Expected trusted JSON block');
  return JSON.parse(block.text);
}
export function briefAnswer(scene: BenchScene): Brief {
  const counts = new Map<string, number>();
  for (const item of scene.items) {
    const category = catalogue[item.productKey]!.category;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return { onTopic: true, roomType: scene.roomType, style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: [] }, lighting: 'WARM_EVENING', baseboard: false,
    budgetShare: { floor: 0, wall: 0, ceiling: 0, openings: 0, lighting: 0, furniture: 1, appliance: 0, textile: 0 },
    slots: [...counts].map(([category, count]) => ({ category, count: count as Brief['slots'][number]['count'], surfaceTarget: 'NONE', colours: [], priority: 5, mustHave: true, named: true })),
    summary: `Offline benchmark ${scene.id}`, unmet: [] };
}
export function selectionAnswer(request: AiRequest<unknown>) {
  const slots = trusted(request).slots as { slotId: string }[];
  return { picks: slots.map((s) => ({ slotId: s.slotId, choice: 'c1', variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
}
export function relationsAnswer(request: AiRequest<unknown>) {
  const data = trusted(request);
  const items = (data.items ?? []) as { alias: string; category: string }[];
  const alias = (category: string) => items.find((i) => i.category === category)?.alias;
  const seats = items.filter((i) => ['kanepe', 'koltuk', 'berjer'].includes(i.category)).map((i) => i.alias);
  const bed = alias('yatak'), table = alias('yemek-masasi'), sofa = alias('kanepe'), focal = alias('tv-unitesi');
  let night = 0;
  return { relations: items.map((i) => {
    switch (i.category) {
      case 'tv-unitesi': return { item: i.alias, against: { wallIndex: 0 } };
      case 'televizyon': return { item: i.alias, ...(focal ? { onSurface: focal } : {}) };
      case 'kanepe': return { item: i.alias, against: { wallIndex: 2 }, ...(focal ? { facing: focal } : {}) };
      case 'berjer': case 'koltuk': return { item: i.alias, ...(alias('sehpa') ? { facing: alias('sehpa') } : {}) };
      case 'sehpa': return { item: i.alias, ...(sofa ? { facing: sofa } : {}) };
      case 'hali': return { item: i.alias, ...(seats.length ? { under: [...seats, ...(alias('sehpa') ? [alias('sehpa')!] : [])] } : {}) };
      case 'yatak': return { item: i.alias, against: { wallIndex: 2 } };
      case 'komodin': return { item: i.alias, ...(bed ? { beside: { itemId: bed, side: night++ % 2 ? 'right' : 'left', gapM: 0.05 } } : {}) };
      case 'sandalye': return { item: i.alias, ...(table ? { facing: table } : {}) };
      case 'yemek-masasi': return { item: i.alias, zone: 'z-centre' };
      case 'gardirop': case 'kitaplik': return { item: i.alias, against: { wallIndex: 3 } };
      default: return { item: i.alias };
    }
  }) };
}

/** Import captures read-only, discarding names/prose/unknown fields before persisting a bench copy. */
export function captureInput(record: { input?: SerialisedLayoutInput; data?: { input?: SerialisedLayoutInput } }) {
  const input = record.input ?? record.data?.input;
  if (!input) throw new Error('Not a layout capture');
  return deserialiseLayoutInput(captureSafe(input) as SerialisedLayoutInput);
}
