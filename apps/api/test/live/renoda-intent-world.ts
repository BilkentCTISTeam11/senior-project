import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { chatSystem } from '../../src/ai/chat/chat.prompt';
import { ChatCommerceTools } from '../../src/ai/chat/commerce-tools';
import { ChatDesignTools } from '../../src/ai/chat/design-tools';
import { ChatTools } from '../../src/ai/chat/tools';
import type { AiChatRequest } from '../../src/ai/ai.types';
import { NAMES, PRODUCTS, SCENE_SPECS, type ChatObservation, type Clause, type SceneKey } from './renoda-intent-cases';

/*
 * The deterministic world of the RenodaIntent semantic evaluation (shared by the live harness and the offline replay): the 7 x 5 m rooms of
 * renoda-intent-cases.ts as a RoomDocument + SceneDocument, and the REAL chat tool classes on a fake owner/catalogue port (no DB).
 */
export const DESIGN_ID = '00000000-0000-4000-8000-00000000d001';
export const ROOM_ID = '00000000-0000-4000-8000-00000000a001';
export const EVAL_USER = 'intent-eval';
// -- deterministic world ---------------------------------------------------------------------------------------------------------------------
const productId = (key: string) => `00000000-0000-4000-8000-${(0x900 + Object.keys(PRODUCTS).indexOf(key)).toString(16).padStart(12, '0')}`;
export interface World { room: ReturnType<typeof RoomDocumentSchema.parse>; scene: SceneDocument; dims: Map<string, { width: number; depth: number; height: number; categorySlug: string }>; categoryOf: (id: string) => string }
export function worldOf(sceneKey: SceneKey): World {
  const spec = SCENE_SPECS[sceneKey];
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const items = spec.items.map((i) => ({ id: i.id, productId: productId(i.product), variantId: null, assetVersion: 2, position: { x: i.x, y: 0, z: i.z }, rotationY: i.rotationY ?? 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem);
  const scene: SceneDocument = { ...emptyScene(ROOM_ID), items };
  const dims = new Map(Object.entries(PRODUCTS).map(([key, p]) => [productId(key), { width: p.dims[0], depth: p.dims[1], height: p.dims[2], categorySlug: p.category }]));
  const keyOf = new Map(spec.items.map((i) => [i.id, i.product]));
  return { room, scene, dims, categoryOf: (id) => PRODUCTS[keyOf.get(id)!]!.category };
}

/** The real chat tool class on a fake owner/catalogue port (no DB): get_my_design and propose_rearrange run exactly the production code. */
export function chatKit(world: World) {
  process.env.AI_TARGETED_MOVE = '1';
  const prisma = { room: { findFirst: async () => ({ id: ROOM_ID, name: 'Eval room', document: world.room }) } };
  const designs = {
    get: async () => ({ id: DESIGN_ID, roomId: ROOM_ID, name: 'Eval design', scene: world.scene, itemCount: world.scene.items.length, cost: { total: 0 } }),
    catalogFor: async () => ({ dims: world.dims, priced: new Map([...world.dims.keys()].map((id) => [id, { name: NAMES[Object.keys(PRODUCTS)[parseInt(id.slice(-12), 16) - 0x900]!] ?? 'Item' }])) }),
  };
  const design = new ChatDesignTools(prisma as never, designs as never, {} as never);
  const tools = new ChatTools({} as never, prisma as never, design);
  const commerce = new ChatCommerceTools({} as never, {} as never);
  return { design, definitions: [...tools.definitionsFor(EVAL_USER), ...commerce.definitions] };
}

export async function chatMessages(kit: ReturnType<typeof chatKit>, brief: string): Promise<AiChatRequest['messages']> {
  const read = await kit.design.execute('get_my_design', { designId: DESIGN_ID }, EVAL_USER);
  return [
    { role: 'user', content: brief },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_eval_read1', name: 'get_my_design', input: { designId: DESIGN_ID } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_eval_read1', content: read.content }] },
  ];
}
export const chatSystemBlocks = () => [...chatSystem(true), { type: 'text' as const, text: `Verified open design context: ${DESIGN_ID}. Use this designId for design tools unless the user asks for another owned design.` }];

/** Runs the model's (or the script's) tool_use blocks through the real tool and returns what the scorer needs. */
/** `userRequest` = the user's own message of the case (the chat service hands it to propose_rearrange as the turn; S1.4 vetoes read it). */
export async function observeChat(kit: ReturnType<typeof chatKit>, calls: { name: string; input: unknown }[], userRequest?: string): Promise<ChatObservation> {
  const first = calls.find((c) => c.name === 'propose_rearrange');
  const obs: ChatObservation = { toolNames: calls.map((c) => c.name) };
  if (!first) return obs;
  const input = (first.input ?? {}) as Record<string, unknown>;
  obs.rearrange = { moveTargets: input.moveTargets, moveReference: input.moveReference, moveReferences: input.moveReferences, moveItemIds: input.moveItemIds, destination: input.destination, ...(typeof input.note === 'string' ? { note: input.note } : {}) };
  const out = await kit.design.execute('propose_rearrange', { ...input, designId: DESIGN_ID }, EVAL_USER, undefined, userRequest === undefined ? undefined : { userRequest });
  const p = out.placement as { moveItemIds?: string[]; moveReferenceItemId?: string; moveReferenceItemIds?: string[]; note?: string; canonicalDestination?: Clause[]; userRequest?: string } | undefined;
  let error: string | undefined;
  if (out.is_error) { try { error = String((JSON.parse(out.content.replace(/<\/?UNTRUSTED_DATA>/g, '')) as { error?: string }).error ?? 'ERROR').slice(0, 40); } catch { error = 'ERROR'; } }
  obs.exec = { ok: !out.is_error, ...(error ? { error } : {}), ...(p?.moveItemIds ? { moveItemIds: p.moveItemIds } : {}), ...(p?.moveReferenceItemId ? { moveReferenceItemId: p.moveReferenceItemId } : {}), ...(p?.moveReferenceItemIds ? { moveReferenceItemIds: p.moveReferenceItemIds } : {}), ...(p?.note ? { note: p.note } : {}), ...(p?.canonicalDestination ? { canonicalDestination: p.canonicalDestination } : {}), ...(p?.userRequest ? { userRequest: p.userRequest } : {}) };
  return obs;
}

