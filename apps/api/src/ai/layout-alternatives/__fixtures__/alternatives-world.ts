/**
 * A DB-free world for the layout-alternatives service: the REAL scene-engine (generation, verification, validation), an in-memory design
 * with the same compare-and-set rule as `DesignsService.commitPrepared`, and an in-memory `aiLayoutProposal` table with a rolling-back
 * `$transaction`.
 */
import { validateScene, withExternalDims, type ProductDims } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { PooledLayoutRunner } from '../../propose/solver-runner';
import { runVerifyTask } from '../layout-alternatives.verify-task';
import type { AlternativesApplyGate } from '../layout-alternatives.gate';
import { LayoutAlternativesService } from '../layout-alternatives.service';

export const USER = '00000000-0000-4000-8000-0000000000a1';
export const OTHER_USER = '00000000-0000-4000-8000-0000000000a2';
export const DESIGN_ID = '00000000-0000-4000-8000-0000000000d1';
export const OTHER_DESIGN_ID = '00000000-0000-4000-8000-0000000000d2';
export const ROOM_ID = '00000000-0000-4000-8000-000000000001';

const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug });
export const PRODUCTS: ReadonlyMap<string, ProductDims> = new Map([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['armchair', dims('armchair', 0.8, 0.8, 0.8, 'koltuk')], ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')],
  ['lamp', dims('lamp', 0.52, 0.52, 1.72, 'lambader')], ['unit', dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi')],
]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem =>
  ({ id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });
export const ROOM: RoomDocument = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.7,
  openings: [{ id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
/** The same crowded little living room the engine pipeline spec uses (its current layout has its own safety problems; alternatives resolve them). */
export const BASE_ITEMS: PlacedItem[] = [
  item('sofa', 'sofa', 1.2, 3.8, Math.PI), item('unit', 'unit', 3, 0.4, 0), item('coffee', 'coffee', 3, 3.2), item('arm', 'armchair', 5.2, 3.6, -Math.PI / 2), item('lamp', 'lamp', 5.4, 0.6),
];
export const BASE_SCENE: SceneDocument = { ...emptyScene(ROOM_ID), items: BASE_ITEMS };

export interface Row { [key: string]: unknown; id: string; userId: string; designId: string; status: string }
export interface DesignRow { id: string; userId: string; roomId: string; version: number; scene: unknown; itemCount: number; deletedAt: null }

export class FakeDesigns {
  design: DesignRow = { id: DESIGN_ID, userId: USER, roomId: ROOM_ID, version: 3, scene: BASE_SCENE, itemCount: BASE_ITEMS.length, deletedAt: null };
  writes = 0;
  owned = async (userId: string, id: string) => {
    if (userId !== this.design.userId || id !== this.design.id) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    return { ...this.design } as never;
  };
  roomDocument = async () => ROOM;
  catalogForProductIds = async () => ({ dims: PRODUCTS }) as never;
  evaluate = async (_roomId: string, scene: SceneDocument) => ({ validation: validateScene(ROOM, scene, PRODUCTS), dims: withExternalDims(PRODUCTS, scene.items), cost: {} }) as never;
  assertProductRules = async () => undefined;
  prepareSave = async (_user: string, design: { version: number }, input: { scene: unknown; baseVersion: number }) => {
    if (design.version !== input.baseVersion) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'changed' });
    return { scene: SceneDocumentSchema.parse(input.scene) } as never;
  };
  commitPrepared = async (_tx: unknown, _user: string, prepared: { scene: SceneDocument }, input: { baseVersion: number }) => {
    if (this.design.version !== input.baseVersion) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'changed' });
    this.writes += 1;
    this.design = { ...this.design, scene: prepared.scene, version: this.design.version + 1, itemCount: prepared.scene.items.length };
    return { ...this.design } as never;
  };
}

export class FakePrisma {
  rows: Row[] = [];
  events: { data: { metadata: unknown; type: string; userId: string } }[] = [];
  /** Test hook: makes the proposal update lose a race (count 0) once. */
  loseNextUpdate = false;
  private seq = 0;
  constructor(private readonly designs: FakeDesigns) {}
  aiChatMessage = { findFirst: async (_args: unknown): Promise<unknown> => null };
  design = { findFirst: async ({ where }: { where: { id: string; userId: string } }) => {
    const row = this.designs.design;
    return row.id === where.id && row.userId === where.userId ? row : null;
  } };

  private match(r: Row, where: Record<string, unknown>): boolean { return Object.entries(where).every(([k, v]) => r[k] === v); }
  aiLayoutProposal = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `00000000-0000-4000-8000-00000000f${String(++this.seq).padStart(3, '0')}`, createdAt: new Date(), decidedAt: null, acceptedCandidateId: null, acceptedVersion: null,
        acceptedSceneDigest: null, undoneVersion: null, profileRef: null, ...JSON.parse(JSON.stringify(data)) } as Row;
      this.rows.push(row);
      return row;
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }) => this.rows.find((r) => this.match(r, where)) ?? null,
    findMany: async ({ where, skip = 0 }: { where: { userId: string; designId: string; status: { in: string[] } }; skip?: number }) =>
      this.rows.filter((r) => r.userId === where.userId && r.designId === where.designId && where.status.in.includes(r.status))
        .sort((a, b) => ((b.createdAt as Date).getTime() - (a.createdAt as Date).getTime()) || (b.id < a.id ? -1 : 1)).slice(skip).map((r) => ({ id: r.id })),
    deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => { const n = this.rows.length; this.rows = this.rows.filter((r) => !where.id.in.includes(r.id)); return { count: n - this.rows.length }; },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (this.loseNextUpdate && where.status === 'open' && data.status === 'accepted') { this.loseNextUpdate = false; return { count: 0 }; }
      const hits = this.rows.filter((r) => this.match(r, where));
      for (const r of hits) Object.assign(r, JSON.parse(JSON.stringify(data)));
      return { count: hits.length };
    },
  };
  lockCalls = 0;
  $executeRaw = async () => { this.lockCalls += 1; return 1; };
  interactionEvent = { create: async (arg: { data: { metadata: unknown; type: string; userId: string } }) => { this.events.push(arg); return arg; } };
  $transaction = async <T>(fn: (tx: FakePrisma) => Promise<T>): Promise<T> => {
    const rows = JSON.parse(JSON.stringify(this.rows)) as Row[], design = { ...this.designs.design }, events = [...this.events], writes = this.designs.writes;
    try { return await fn(this); } catch (error) {
      this.rows = rows; this.designs.design = design; this.events = events; this.designs.writes = writes;
      throw error;
    }
  };
}

/** Stands in for the dedicated worker pool: the same engine calls the worker makes, reported as a pool (workers = 1). The real worker is covered by the runner spec. */
export const poolStandIn = (): Pick<PooledLayoutRunner, 'workers' | 'alternatives' | 'verify'> => {
  const inline = new PooledLayoutRunner({ workers: 0, timeoutMs: 15_000 });
  return { workers: 1, alternatives: async (i) => ({ ...(await inline.alternatives(i)), inline: false }), verify: async (i) => ({ result: runVerifyTask(i), inline: false }) };
};

export function makeWorld(gate: AlternativesApplyGate = 'open', runner: Pick<PooledLayoutRunner, 'workers' | 'alternatives' | 'verify'> = poolStandIn()) {
  const designs = new FakeDesigns();
  const prisma = new FakePrisma(designs);
  const service = new LayoutAlternativesService(prisma as never, designs as never, runner, gate);
  return { designs, prisma, runner, service };
}
