import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
const API = '../../../../apps/api';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../../apps/api/src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput } from '../../../../apps/api/src/ai/propose/pipeline';
import { DEFAULT_OPTIONS } from '../../../../apps/api/src/ai/propose/stage-runner';
import { PRODUCTS, SCENES } from '../../../../apps/api/test/placement-bench/renoda-bench/cases';
import { CASES } from '../../../../apps/api/test/live/renoda-intent-cases';
void API;

/*
 * Scratch replay (NO paid calls): the recorded LIVE A5 answer of each negated case (runs-*.jsonl: clauses/other keys, sanitized) is fed as the
 * scripted relations answer into the real ProposalPipeline on the RenodaBench living-room scene, using the same harness pattern as
 * test/placement-bench/renoda-bench/targeted-intent.spec.ts. Verdict: the table moves 0 m, no other item changes, no destination clause reaches the layout.
 */
const DIR = join(__dirname, '..');
const records = ['dry', 'full'].flatMap((p) => { const f = join(DIR, `runs-${p}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : []; });
const placed = (spec: { id: string; product: string; x: number; z: number; rotationY?: number }, ids: Record<string, string>): PlacedItem =>
  ({ id: spec.id, productId: ids[spec.product]!, variantId: null, assetVersion: 2, position: { x: spec.x, y: 0, z: spec.z }, rotationY: spec.rotationY ?? 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;

function build() {
  const spec = SCENES.living;
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const world = new World(room);
  const ids: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = { id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}) };
    world.products.push(product); world.byId.set(product.id, product); ids[key] = product.id;
  });
  return { world, scene: { ...emptyScene(uuid(1)), items: spec.items.map((i) => placed(i, ids)) } as SceneDocument };
}

const out: Record<string, unknown>[] = [];
describe('replay of the live A5 answers of the negated cases', () => {
  for (const lang of ['tr', 'en'] as const) {
    it(`rel-negated-closer:${lang}`, async () => {
      const rec = records.find((r) => r.key === `rel-negated-closer:${lang}`);
      expect(rec, 'live record').toBeTruthy();
      const c = CASES.find((x) => x.id === 'rel-negated-closer')!;
      const brief = c.brief[lang];
      const { world, scene } = build();
      const usage = new FakeUsage();
      let sawRelationsCall = 0;
      const relations: Responder = (request) => {
        sawRelationsCall++;
        const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[] };
        const moved = trusted.items[0]!.alias;
        const aliasOf = (id: string) => { const it = scene.items.find((i) => i.id === id)!; return trusted.fixed.find((f) => Math.abs(f.centreM[0]! - it.position.x) < 0.006 && Math.abs(f.centreM[1]! - it.position.z) < 0.006)!.alias; };
        // The recorded live answer: its destination clauses (empty for both negated cases), ids translated back to this scene's aliases.
        const destination = (rec!.clauses as Record<string, unknown>[]).map((cl) => ({ ...cl, ...(cl.referenceId ? { referenceId: aliasOf(cl.referenceId as string) } : {}) }));
        return { relations: [{ item: moved, ...(destination.length ? { destination } : {}) }] };
      };
      const ai = new FakeAi(usage, { relations });
      vi.stubEnv('AI_TARGETED_MOVE', '1'); vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental'); vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
      const captures: { input: { relations?: unknown } }[] = [];
      const pipeline = new ProposalPipeline({ ai, usage, candidates: world.candidates, products: world.productsPort as never, model: usage.model, layout: inlineLayoutRunner, catalog: world.catalog, observe: { layout: (x) => captures.push(x as never) } }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
      const input: PipelineInput = {
        roomId: scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-renodabench01', lease: ai.lease, startedAt: Date.now(),
        mode: 'PLACE_ONLY', brief, priceBand: null, allowMoveManual: true, pinned: [], room: world.room, working: scene, stored: scene,
        maxNewItems: 15, styles: [], moveItemIds: ['table-1'], moveReferenceItemId: 'tv-1',
      };
      const res = await pipeline.run(input);
      const before = scene.items.find((i) => i.id === 'table-1')!, after = res.scene.items.find((i) => i.id === 'table-1')!;
      const moved = Math.hypot(after.position.x - before.position.x, after.position.z - before.position.z);
      const others = scene.items.filter((i) => i.id !== 'table-1').filter((i) => JSON.stringify(res.scene.items.find((f) => f.id === i.id)) !== JSON.stringify(i)).map((i) => i.id);
      const last = captures[captures.length - 1];
      const rel = ((last?.input.relations as { items?: { item: string; destination?: unknown[] }[] } | undefined)?.items ?? []).find((r) => r.item && r.destination);
      const row = {
        key: `rel-negated-closer:${lang}`, liveClauses: rec!.clauses, relationsRequests: sawRelationsCall, movedM: Math.round(moved * 1e6) / 1e6, otherItemsChanged: others,
        destinationReachingLayout: rel?.destination ?? [], intentStatus: res.intentOutcome?.status ?? 'absent', intentItems: res.intentOutcome?.items ?? [], warnings: res.warnings.map((w) => w.code),
      };
      out.push(row);
      fs.writeFileSync(join(DIR, 'replay-negated-results.json'), JSON.stringify(out, null, 2));
      expect(moved).toBe(0);
      expect(others).toEqual([]);
      expect(row.destinationReachingLayout).toEqual([]);
    });
  }
});
