import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { vi } from 'vitest';
import { ChatDesignTools, type ChatDesignToolResult } from '../../../src/ai/chat/design-tools';
import type { InteractionContext, InteractionOperation } from '../../../src/ai/propose/interaction-context';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../../src/ai/propose/pipeline';
import { DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import type { Placement } from '../../../src/ai/chat/chat.events';
import { PRODUCTS, SCENES, type A5Helpers, type ItemSpec } from './cases';
import { footprintGap, poseOfItem, type Size } from './geometry';

/*
 * RenodaBench multi-turn (S1.3): a conversation is a list of turns. Each turn runs the REAL chat tool resolver (ChatDesignTools.execute with the
 * scripted tool input a model would send, on a fake owner/catalogue port) and, when it returns a card, the REAL ProposalPipeline (scripted A5).
 * `WebSim` plays the editor: it keeps the lifecycle the web keeps (apps/web/src/editor/ai-panel/interactionLog.ts: proposed / previewing /
 * applied / rejected / undone, newest last, 5 ops, afterPoses from the applied scene, designVersion = the saved version after the pre-send
 * save, appliedAtVersion = the first saved version that holds the apply) and feeds the resulting InteractionContext to the next turn.
 */
export const USER = 'multi-turn-user';
export const DESIGN_ID = '00000000-0000-4000-8000-00000000d002';
const ROOM_ID = '00000000-0000-4000-8000-00000000a002';

// -- scenes ----------------------------------------------------------------------------------------------------------------------------
const chair2: ItemSpec = { id: 'chair-2', product: 'chair', x: 3.9, z: 4.1, rotationY: Math.PI };
const chair3: ItemSpec = { id: 'chair-3', product: 'chair', x: 2.4, z: 4.2, rotationY: Math.PI };
export const MT_SCENES = {
  living: SCENES.living,
  twoChairs: { name: 'twoChairs', room: SCENES.living.room, items: [...SCENES.living.items, chair2] },
  threeChairs: { name: 'threeChairs', room: SCENES.living.room, items: [...SCENES.living.items, chair2, chair3] },
} as const;
export type MtScene = keyof typeof MT_SCENES;

// -- the world ---------------------------------------------------------------------------------------------------------------------------
interface Built { world: World; scene: SceneDocument; sizes: Record<string, Size>; room: ReturnType<typeof RoomDocumentSchema.parse> }
export function build(sceneName: MtScene): Built {
  const spec = MT_SCENES[sceneName];
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const world = new World(room);
  const productIds: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = { id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}) };
    world.products.push(product); world.byId.set(product.id, product); productIds[key] = product.id;
  });
  const items = spec.items.map((i) => ({ id: i.id, productId: productIds[i.product]!, variantId: null, assetVersion: 2, position: { x: i.x, y: 0, z: i.z }, rotationY: i.rotationY ?? 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem);
  const sizes: Record<string, Size> = {};
  for (const i of spec.items) sizes[i.id] = { width: PRODUCTS[i.product]!.dims[0], depth: PRODUCTS[i.product]!.dims[1] };
  return { world, scene: { ...emptyScene(uuid(1)), items }, sizes, room };
}

// -- the web (lifecycle mirror) ---------------------------------------------------------------------------------------------------------
type Status = InteractionOperation['status'];
interface Entry { op: InteractionOperation; seq: number; before: SceneDocument | null; after: SceneDocument | null; pendingVersion: boolean }
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export interface TurnSpec {
  /** What the user typed (for the report). */
  say: string;
  /** The tool input the model sends (without designId). */
  tool: Record<string, unknown>;
  /** The scripted A5 answer (default: a bare item). */
  a5?: (h: A5Helpers) => { item: string; [k: string]: unknown };
  viewHeadingRad?: number;
  /** A partial preview: what the user does. Default approve. */
  decision?: 'approve' | 'reject';
}
export type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
export interface TurnResult {
  say: string;
  /** The context this message carried. */
  context: InteractionContext;
  tool: ChatDesignToolResult;
  /** Error code of the tool, when it refused. */
  toolError?: string;
  placement?: Rearrange;
  ran: boolean;
  outcome?: string;
  recoveryReason?: string;
  intentItems?: { itemId: string; operation: string; frame?: string; direction?: string; achievedM: number }[];
  warnings: string[];
  thrown?: string;
  /** The server scene BEFORE this turn and the scene the pipeline returned (when it ran). */
  before: SceneDocument;
  returned?: SceneDocument;
  /** What the editor shows after the turn (an applied result, or unchanged). */
  after: SceneDocument;
  status?: Status;
}

export class WebSim {
  readonly built: Built;
  /** The saved design (what the server tools read) and its version. */
  saved: SceneDocument;
  /** The version this editor knows (what it sends) and the version the server holds (what the tools read); another device can move the server on. */
  version = 7;
  serverVersion = 7;
  /** The editor's scene (a result applied but not yet saved lives only here) and its undo stack. */
  editor: SceneDocument;
  past: SceneDocument[] = [];
  future: SceneDocument[] = [];
  dirty = false;
  selected: string[] = [];
  private entries: Entry[] = [];
  private seq = 0;
  private count = 0;
  readonly design: ChatDesignTools;
  readonly results: TurnResult[] = [];

  constructor(sceneName: MtScene) {
    this.built = build(sceneName);
    this.saved = this.built.scene; this.editor = this.built.scene;
    const { world } = this.built;
    const dims = new Map(world.products.filter((p) => p.dims).map((p) => [p.id, { width: p.dims![0], depth: p.dims![1], height: p.dims![2], categorySlug: p.category }]));
    const priced = new Map(world.products.map((p) => [p.id, { name: p.name }]));
    const prisma = { room: { findFirst: async () => ({ id: ROOM_ID, name: 'Multi-turn room', document: this.built.room }) } };
    const designs = {
      get: async () => ({ id: DESIGN_ID, roomId: ROOM_ID, name: 'Multi-turn design', scene: this.saved, version: this.serverVersion, itemCount: this.saved.items.length, cost: { total: 0 } }),
      catalogFor: async () => ({ dims, priced }),
    };
    this.design = new ChatDesignTools(prisma as never, designs as never, {} as never);
  }

  // The editor: what the user does outside the chat.
  select(...ids: string[]) { this.selected = ids; }
  undo() {
    const previous = this.past.pop(); if (!previous) throw new Error('nothing to undo');
    this.future.unshift(this.editor); this.editor = previous; this.dirty = true;
    this.reconcile();
  }
  deleteItem(id: string) { this.editScene((scene) => ({ ...scene, items: scene.items.filter((i) => i.id !== id) })); }
  dragItem(id: string, x: number, z: number) { this.editScene((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === id ? { ...i, position: { ...i.position, x, z } } : i)) })); }
  private editScene(change: (scene: SceneDocument) => SceneDocument) { this.past.push(this.editor); this.future = []; this.editor = change(this.editor); this.dirty = true; this.reconcile(); }
  /** Another device saved a change: the server's design moves on, this editor does not know yet. */
  externalSave(change: (scene: SceneDocument) => SceneDocument) { this.saved = change(this.saved); this.serverVersion += 1; }

  /** `saveOpenDesignBeforeChat`: the unsaved edits go to the server first, so the version read after it holds them. */
  private flush() {
    if (!this.dirty) return;
    this.saved = this.editor; this.serverVersion += 1; this.version = this.serverVersion; this.dirty = false;
    for (const e of this.entries) if (e.pendingVersion) { e.pendingVersion = false; e.op.appliedAtVersion = this.version; }
  }
  /** `buildInteractionContext`: after the save, the last 5 operations oldest first. */
  context(): InteractionContext {
    this.flush();
    const operations = [...this.entries].sort((a, b) => a.seq - b.seq).slice(-5).map((e) => clone(e.op));
    return { designId: DESIGN_ID, designVersion: this.version, selectedItemIds: [...this.selected], operations };
  }
  /** Undo / redo recognised from the editor history (the web's `reconcile`). */
  private reconcile() {
    for (const e of this.entries) {
      if (!e.after) continue;
      const live = this.editor === e.after || this.past.includes(e.after);
      if (e.op.status === 'applied' && !live && (this.editor === e.before || this.future.includes(e.after))) { e.op.status = 'undone'; e.pendingVersion = false; }
      else if (e.op.status === 'undone' && live && this.editor !== e.before) { e.op.status = 'applied'; e.pendingVersion = true; }
    }
  }
  private entry(id: string): Entry | undefined { return this.entries.find((e) => e.op.id === id); }
  private touch(id: string, placement: Rearrange, patch: (e: Entry) => void) {
    let e = this.entry(id);
    if (!e) { e = { op: { id, status: 'proposed', targetIds: [], referenceIds: [] }, seq: ++this.seq, before: null, after: null, pendingVersion: false }; this.entries.push(e); }
    e.op.targetIds = [...(placement.moveItemIds ?? [])];
    e.op.referenceIds = placement.moveReferenceItemIds ? [...placement.moveReferenceItemIds] : placement.moveReferenceItemId ? [placement.moveReferenceItemId] : [];
    const hint = (placement.canonicalDestination?.[0] ?? placement.destinationHint) as { kind: InteractionOperation['kind']; direction?: string; frame?: 'view' | 'world' | 'reference'; amount?: string } | undefined;
    if (hint) {
      if (e.op.kind === undefined) e.op.kind = hint.kind;
      if (hint.direction) e.op.direction = hint.direction;
      if (hint.frame) e.op.frame = hint.frame;
      // only a comparative amount word is an `amount`; metres travel as achievedM
      if (hint.amount && ['slight', 'little', 'default', 'significant'].includes(hint.amount)) e.op.amount = hint.amount;
    }
    patch(e);
  }

  /** One conversation turn: send the message (with the context), run the tool, run the proposal the card stands for, apply the user's decision. */
  async turn(turn: TurnSpec): Promise<TurnResult> {
    const id = `turn-${++this.count}`;
    vi.stubEnv('AI_TARGETED_MOVE', '1');
    const context = this.context(); // the pre-send save happens first: the scene the server reads is the saved one
    const before = this.saved;
    const tool = await this.design.execute('propose_rearrange', { ...turn.tool, designId: DESIGN_ID }, USER, context);
    const result: TurnResult = { say: turn.say, context, tool, ran: false, warnings: [], before, after: this.editor };
    if (tool.is_error) {
      try { result.toolError = String((JSON.parse(tool.content.replace(/<\/?UNTRUSTED_DATA>/g, '')) as { error?: string }).error); } catch { result.toolError = 'UNPARSEABLE'; }
      this.results.push(result);
      return result;
    }
    const placement = tool.placement as Placement | undefined;
    if (!placement || placement.kind !== 'rearrange' || !placement.moveItemIds?.length) { this.results.push(result); return result; }
    result.placement = placement;
    this.touch(id, placement, () => { /* proposed */ });
    const run = await this.runPipeline(placement, turn);
    result.ran = true; result.thrown = run.thrown;
    result.warnings = (run.out?.warnings ?? []).map((w) => w.code);
    const intent = run.out?.intentOutcome;
    result.outcome = run.out ? outcomeOf(result.warnings, intent?.status) : `rejected(${run.thrown})`;
    result.recoveryReason = intent?.recovery?.reason;
    result.intentItems = intent?.items.map((i) => ({ itemId: i.itemId, operation: i.operation, ...(i.frame ? { frame: i.frame } : {}), ...(i.direction ? { direction: i.direction } : {}), achievedM: i.achievedM }));
    result.returned = run.out?.scene;
    const apply = (scene: SceneDocument) => {
      this.touch(id, placement, (e) => {
        const first = intent?.items[0];
        if (first) {
          e.op.kind ??= first.operation;
          if (first.direction) e.op.direction = first.direction;
          if (first.frame) e.op.frame = first.frame;
          e.op.achievedM = first.achievedM;
        }
        e.op.status = 'applied'; e.before = this.editor; e.after = scene; e.pendingVersion = true;
        const poses: Record<string, { x: number; z: number; rotationY: number }> = {};
        for (const target of e.op.targetIds) { const item = scene.items.find((i) => i.id === target); if (item) poses[target] = { x: item.position.x, z: item.position.z, rotationY: item.rotationY }; }
        e.op.afterPoses = poses;
      });
      this.past.push(this.editor); this.future = []; this.editor = scene; this.dirty = true;
    };
    const finalise = (status: Status) => this.touch(id, placement, (e) => { e.op.status = status; });
    if (!run.out) finalise('rejected');
    else if (result.outcome === 'satisfied' || result.outcome === 'reduced') apply(run.out.scene);
    else if (result.outcome === 'partial') {
      const first = intent?.items[0];
      this.touch(id, placement, (e) => { e.op.status = 'previewing'; if (first) { e.op.kind ??= first.operation; e.op.achievedM = first.achievedM; } });
      if ((turn.decision ?? 'approve') === 'approve') apply(run.out.scene); else finalise('rejected');
    } else finalise('rejected'); // recovery_needed / infeasible / unsupported / unresolved: nothing was applied
    result.status = this.entry(id)?.op.status;
    result.after = this.editor;
    this.results.push(result);
    return result;
  }

  private async runPipeline(placement: Rearrange, turn: TurnSpec) {
    const { world } = this.built;
    const scene = this.saved;
    const run: { out?: Awaited<ReturnType<ProposalPipeline['run']>>; thrown?: string } = {};
    const usage = new FakeUsage();
    const relations: Responder = (request) => {
      const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[]; zones?: { id: string }[] };
      const h: A5Helpers = {
        moved: trusted.items[0]!.alias, zoneIds: (trusted.zones ?? []).map((z) => z.id),
        fixed: (itemId) => {
          const item = scene.items.find((i) => i.id === itemId)!;
          const row = trusted.fixed.find((f) => Math.abs(f.centreM[0]! - item.position.x) < 0.006 && Math.abs(f.centreM[1]! - item.position.z) < 0.006);
          if (!row) throw new Error(`no fixed alias for ${itemId}`);
          return row.alias;
        },
      };
      return { relations: [turn.a5 ? turn.a5(h) : { item: h.moved }] };
    };
    const ai = new FakeAi(usage, { relations });
    vi.stubEnv('AI_TARGETED_MOVE', '1'); vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental'); vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
    const pipeline = new ProposalPipeline({
      ai, usage, candidates: world.candidates, products: world.productsPort as never, model: usage.model, layout: inlineLayoutRunner, catalog: world.catalog,
    }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
    const references = placement.moveReferenceItemIds;
    const input: PipelineInput = {
      roomId: scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: this.serverVersion, operationId: `prop-mt-${this.count}`, lease: ai.lease, startedAt: Date.now(),
      mode: 'PLACE_ONLY', brief: placement.note ?? '', priceBand: null, allowMoveManual: true, pinned: [], room: world.room, working: scene, stored: scene, maxNewItems: 15, styles: [],
      moveItemIds: placement.moveItemIds,
      ...(references ? { moveReferenceItemId: references[0]!, moveReferenceItemIds: [...references] } : placement.moveReferenceItemId ? { moveReferenceItemId: placement.moveReferenceItemId } : {}),
      ...(placement.destinationHint ? { destinationHint: placement.destinationHint as never } : {}),
      ...(placement.canonicalDestination?.length ? { canonicalDestination: placement.canonicalDestination as never } : {}),
      ...(placement.userRequest ? { userRequest: placement.userRequest } : {}),
      ...(placement.extraConstraints?.length ? { extraConstraints: placement.extraConstraints } : {}),
      ...(placement.keepItemIds?.length ? { keepItemIds: placement.keepItemIds } : {}),
      ...(turn.viewHeadingRad !== undefined ? { viewHeadingRad: turn.viewHeadingRad } : {}),
    };
    try { run.out = await pipeline.run(input); } catch (error) {
      run.thrown = `${(error as { code?: string }).code ?? (error as Error).constructor.name}:${JSON.stringify((error as { details?: unknown }).details ?? {}).slice(0, 160)}`;
    }
    return run;
  }

  /** The operations as the next message would carry them (after its save). */
  peekOperations(): InteractionOperation[] { return this.context().operations; }
}

/** Reported outcome from the response (the order of the targeted-intent spec). */
function outcomeOf(codes: string[], status: string | undefined): string {
  for (const [code, outcome] of [['LAYOUT_INTENT_RECOVERY_NEEDED', 'recovery_needed'], ['LAYOUT_INTENT_INFEASIBLE', 'infeasible'], ['LAYOUT_INTENT_UNSUPPORTED', 'unsupported'], ['LAYOUT_INTENT_PARTIAL', 'partial'], ['LAYOUT_INTENT_UNRESOLVED', 'unresolved'], ['LAYOUT_INTENT_REDUCED', 'reduced']] as const) {
    if (codes.includes(code)) return outcome;
  }
  return status === 'recovery_needed' ? 'recovery_needed' : 'satisfied';
}

// -- independent measurements (geometry.ts only; nothing from the engine's objective) ------------------------------------------------------
export const itemOf = (scene: SceneDocument, id: string): PlacedItem => { const item = scene.items.find((i) => i.id === id); if (!item) throw new Error(`no item ${id}`); return item; };
export const gapBetween = (sim: WebSim, scene: SceneDocument, a: string, b: string): number => footprintGap(poseOfItem(itemOf(scene, a)), sim.built.sizes[a]!, poseOfItem(itemOf(scene, b)), sim.built.sizes[b]!);
const exact = (a: PlacedItem, b: PlacedItem) => JSON.stringify([a.position, a.rotationY, a.anchor]) === JSON.stringify([b.position, b.rotationY, b.anchor]);
/** Ids whose pose differs between two scenes (an added or removed item counts). */
export function changedIds(from: SceneDocument, to: SceneDocument): string[] {
  const ids = new Set([...from.items.map((i) => i.id), ...to.items.map((i) => i.id)]);
  return [...ids].filter((id) => { const a = from.items.find((i) => i.id === id), b = to.items.find((i) => i.id === id); return !a || !b || !exact(a, b); }).sort();
}
export const moved = (from: SceneDocument, to: SceneDocument, id: string): number => {
  const a = itemOf(from, id), b = itemOf(to, id);
  return Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z);
};
