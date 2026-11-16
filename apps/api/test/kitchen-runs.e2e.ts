import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type KitchenRun, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { seedInContext } from '../src/config-lines/seed/cli';
import { type Prisma } from '../src/generated/prisma/client';
import { perfTemplates, type PerfTemplate } from '../prisma/dev/perf-kitchen';
import { adminToken, bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';
import { cv3E2eDatabase } from './helpers/recess-fixture';

/**
 * CV3-03b (§7, §11): server normalisation of kitchen runs on save, check and the public share, and the geometric
 * baseline that keeps an unchanged design saveable after a room edit. Runs on `keyif_cv3_e2e` only. The suite seeds the
 * Renoda standard line (platform owner, a singleton) before it runs and removes the platform owner rows again after it,
 * as the other CV3 suites do; every user it registers is deleted at the end. CUSTOM_FURNITURE_ENABLED is switched on the
 * app's own config instance.
 */
describe('CV3-03b kitchen runs on the server', () => {
  // keyif_cv3_e2e locally; the throwaway `keyif` Postgres of GitHub Actions CI (see assertE2eDatabase).
  const DATABASE = cv3E2eDatabase();
  const api = '/api/v1';
  const CV3 = { 'X-Scene-Capabilities': 'custom-furniture-v1' };
  const emails: string[] = [];
  let t: TestApp;
  let flagOn = true;
  let templates: Map<string, PerfTemplate>;
  let otherLineModule: string;
  let otherLineWallUnit: string;
  let ordinary: string;

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }

  beforeAll(async () => {
    t = await createTestApp();
    const db = (await t.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0]?.db;
    if (db !== DATABASE) throw new Error(`This suite runs on ${DATABASE} only (connected to ${db})`);
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key === 'CUSTOM_FURNITURE_ENABLED' ? flagOn : get(key))) as typeof config.get;
    await purgePlatformOwner();
    await seedInContext({ actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: true, activate: true }, () => undefined);
    templates = await perfTemplates(t.prisma);
    // A second line with one base module, for RUN_LINE_MIXED.
    const admin = bearer(await adminToken(t));
    const stamp = unique('cv3r');
    const line = await t.http().post(`${api}/admin/config-lines`).set(admin).send({
      slug: `ikinci-${stamp}`, name: 'İkinci', kind: 'KITCHEN',
      options: { frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }] },
      carcassDefaults: { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 },
    }).expect(201);
    otherLineModule = (await t.http().post(`${api}/admin/config-lines/${line.body.id}/templates`).set(admin).send({
      name: `İkinci alt ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.86, depth: 0.6,
      payload: {
        params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.86, max: 0.86 }, depth: { min: 0.6, max: 0.6 } },
        options: {}, finishKinds: ['frontFinish'],
      },
    }).expect(201)).body.productId;
    // …and one 0.9 m wall unit, taken down later to be an unpublished member of a shared run.
    otherLineWallUnit = (await t.http().post(`${api}/admin/config-lines/${line.body.id}/templates`).set(admin).send({
      name: `İkinci üst ${stamp}`, moduleType: 'WALL', width: 0.6, height: 0.9, depth: 0.35,
      payload: {
        params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.9, max: 0.9 }, depth: { min: 0.35, max: 0.35 } },
        options: {}, finishKinds: ['frontFinish'],
      },
    }).expect(201)).body.productId;
    await t.http().patch(`${api}/admin/config-lines/${line.body.id}`).set(admin).send({ contentVersion: 1, status: 'ACTIVE' }).expect(200);
    ordinary = (await t.prisma.product.findFirstOrThrow({
      where: {
        status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, kind: 'OBJECT', anchorType: 'FLOOR',
        vendor: { status: 'APPROVED' }, width: { lte: 0.5 }, depth: { lte: 0.5 }, height: { lte: 1 },
        configTemplate: null,
      },
      orderBy: { id: 'asc' },
    })).id;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  // ───────────────────────── fixtures ─────────────────────────

  type Spec = { key: string; run: string; at: number; height?: number; width?: number; options?: Record<string, string | number | boolean> };
  /** A module of the Renoda line as a run member at `at` (its `runOffset`); the cached pose is deliberately wrong. */
  const module = ({ key, run, at, height, width, options }: Spec, id: string): PlacedItem => {
    const tpl = templates.get(key);
    if (!tpl) throw new Error(`template ${key} is not seeded`);
    const wall = key.startsWith('ust') || key === 'kose-ust';
    const size = SIZES[key]!;
    return {
      id, productId: tpl.productId, variantId: null, assetVersion: 1, position: { x: 1, y: 0.3, z: 1 }, rotationY: 0.4,
      anchor: wall ? 'WALL' : 'FLOOR', ...(wall ? { wallIndex: 2 } : {}), origin: 'MANUAL', runId: run, runOffset: at,
      config: {
        templateRev: tpl.currentRev, width: width ?? size.width, height: height ?? size.height, depth: size.depth, options: options ?? {},
        ...(tpl.finishKinds.includes('frontFinish') ? { frontFinish: 'white-matt' } : {}),
        ...(tpl.finishKinds.includes('handle') ? { handle: 'bar-steel' } : {}),
        ...(tpl.finishKinds.includes('carcass') ? { carcass: 'white' } : {}),
      },
    };
  };
  const SIZES: Record<string, { width: number; height: number; depth: number }> = {
    'alt-dolap': { width: 0.6, height: 0.86, depth: 0.6 },
    'l-kose-alt': { width: 0.9, height: 0.86, depth: 0.9 },
    'kor-kose-alt': { width: 1.0, height: 0.86, depth: 0.6 },
    'boy-dolap': { width: 0.6, height: 2.17, depth: 0.6 },
    'yan-panel': { width: 0.018, height: 0.86, depth: 0.6 },
    'ust-dolap': { width: 0.6, height: 0.72, depth: 0.35 },
  };
  const run = (id: string, wallId: string, extra: Partial<KitchenRun> = {}): KitchenRun => ({ id, kind: 'BASE', wall: { wallId }, fixedEnd: 'START', inset: 0, ...extra });

  /** A fresh free user with a 4 × 3.2 m room (door on wall 2) and an empty design. */
  async function fresh() {
    const user = await registerUser(t);
    emails.push(user.email);
    const as = bearer(user.accessToken);
    const roomId = (await t.http().post(`${api}/rooms/rect`).set(as).send({
      name: 'Mutfak', width: 4, depth: 3.2, ceilingHeight: 2.6,
      openings: [{ wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 1.55, swing: 'INWARD_LEFT' }],
    }).expect(201)).body.id as string;
    const id = (await t.http().post(`${api}/designs`).set(as).send({ roomId, name: 'Runs' }).expect(201)).body.id as string;
    const room = async () => RoomDocumentSchema.parse((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document);
    const walls = (await room()).walls!.map((w) => w.id);
    const version = async () => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version;
    return {
      as, roomId, id, walls, room, version,
      scene: (items: PlacedItem[], kitchenRuns: KitchenRun[]): SceneDocument => SceneDocumentSchema.parse({ ...emptyScene(roomId), items, kitchenRuns }),
      put: async (scene: SceneDocument, headers: Record<string, string> = CV3) =>
        t.http().put(`${api}/designs/${id}`).set(as).set(headers).send({ scene, baseVersion: await version() }),
      check: (scene: SceneDocument) => t.http().post(`${api}/designs/${id}/check`).set(as).set(CV3).send({ scene }),
      get: () => t.http().get(`${api}/designs/${id}`).set(as).expect(200),
      patch: (body: Record<string, unknown>) => t.http().patch(`${api}/rooms/${roomId}`).set(as).send(body).expect(200),
    };
  }
  type Issue = { code: string; severity: string; itemIds: string[] };
  const codes = (issues: Issue[], pattern = /^(RUN_|CORNER_|BLIND_|WALL_UNIT|ROOM_BOUNDARY|VERTICAL|STEP|OPENING_FRAME|DOOR_SWING|STRUCTURE|WALL_PEN)/) =>
    issues.filter((i) => pattern.test(i.code)).map((i) => `${i.code}:${i.severity}`).sort();
  const blocks = (issues: Issue[]) => issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code).sort();

  /** A straight base run on wall 0 from the corner: modules of 0.6 m at 0, 0.6, 1.2 … */
  const straight = (n: number, runId = 'b0', wallId?: string) => (d: Awaited<ReturnType<typeof fresh>>) =>
    d.scene(Array.from({ length: n }, (_, i) => module({ key: 'alt-dolap', run: runId, at: i * 0.6 }, `${runId}-${i}`)), [run(runId, wallId ?? d.walls[0]!)]);

  // ───────────────────────── save, check, share ─────────────────────────

  it('offset client poses are stored normalised; runOffset, inset and widths are never changed', async () => {
    const d = await fresh();
    const scene = straight(3)(d);
    const saved = await d.put(scene);
    expect(saved.status, JSON.stringify(saved.body).slice(0, 400)).toBe(200);
    expect(blocks(saved.body.validation.issues)).toEqual([]);
    const stored = SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene);
    // Hand-computed: along wall 0 at runOffset + 0.3, 0.3 m (half the depth) into the room, facing +z.
    expect(stored.items.map((i) => [i.id, i.position.y, i.rotationY, i.runOffset, i.config!.width])).toEqual([
      ['b0-0', 0, 0, 0, 0.6], ['b0-1', 0, 0, 0.6, 0.6], ['b0-2', 0, 0, 1.2, 0.6],
    ]);
    stored.items.forEach((i, n) => {
      expect(i.position.x).toBeCloseTo(0.3 + n * 0.6, 9);
      expect(i.position.z).toBeCloseTo(0.3, 9);
    });
    expect(stored.items.every((i) => i.wallIndex === undefined)).toBe(true);
    expect(stored.kitchenRuns).toEqual(scene.kitchenRuns);
    // `check` runs the same `normalise` as `save` (its re-parse refusal is proven by the unit poison test: through the
    // API the engine's I9 guard never yields a bad pose, and `validateScene` derives poses itself, so no response field
    // can tell a normalised check from a raw one). Here it agrees with the save.
    expect((await d.check(scene)).body.validation).toEqual(saved.body.validation);
    // The stored scene is a fixpoint: saving it again changes nothing but the version.
    const again = await d.put(stored);
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(saved.body.version + 1);
    expect(again.body.scene.items).toEqual(stored.items);
  });

  it('a new run across a door is 400 PLACEMENT_BLOCKED and nothing is written', async () => {
    const d = await fresh();
    // The rect room's door is on wall 2 (offset 1.55, 0.9 m): a run from 1.0 to 2.2 crosses it.
    const before = await d.version();
    const res = await d.put(d.scene([module({ key: 'alt-dolap', run: 'b2', at: 1.0 }, 'a'), module({ key: 'alt-dolap', run: 'b2', at: 1.6 }, 'b')], [run('b2', d.walls[2]!)]));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PLACEMENT_BLOCKED');
    expect(res.body.details.issues.filter((i: Issue) => i.severity === 'BLOCK').map((i: Issue) => i.code)).toContain('RUN_OPENING_CONFLICT');
    expect(await d.version()).toBe(before);
  });

  it('80°: a corner module is a BLOCK; a plain butt joint with clearance saves', async () => {
    const d = await fresh();
    // Vertex 1 at 80°: wall 1 leans in (its end moves to x = 4 − 3.2·cot 80°).
    const lean = 3.2 / Math.tan((80 * Math.PI) / 180);
    await d.patch({ floorPolygon: [[0, 0], [4, 0], [4 - lean, 3.2], [0, 3.2]] });
    const walls = (await d.room()).walls!.map((w) => w.id);
    const runs = [run('p', walls[0]!, { fixedEnd: 'END', corners: { end: 'q' } }), run('q', walls[1]!, { corners: { start: 'p' } })];
    const withL = await d.put(d.scene([module({ key: 'alt-dolap', run: 'p', at: 1 }, 'p1'), module({ key: 'l-kose-alt', run: 'q', at: 0 }, 'q1')], runs));
    expect(withL.status).toBe(400);
    expect(blocks(withL.body.details.issues)).toContain('CORNER_MISMATCH');
    // Plain butt: Q starts 0.6·cot 80° from the vertex, P ends (0.6 + 0.6·cos 80°)/sin 80° from it.
    const t80 = (80 * Math.PI) / 180;
    const butt = d.scene(
      [module({ key: 'alt-dolap', run: 'p', at: (0.6 + 0.6 * Math.cos(t80)) / Math.sin(t80) + 0.001 }, 'p1'), module({ key: 'alt-dolap', run: 'q', at: 0.6 / Math.tan(t80) + 0.001 }, 'q1')],
      runs,
    );
    const saved = await d.put(butt);
    expect(saved.status, JSON.stringify(saved.body).slice(0, 600)).toBe(200);
    expect(blocks(saved.body.validation.issues)).toEqual([]);
  });

  it('mixed lines in one run are a BLOCK', async () => {
    const d = await fresh();
    const other: PlacedItem = {
      ...module({ key: 'alt-dolap', run: 'b0', at: 0.6 }, 'x'), productId: otherLineModule,
      config: { templateRev: 1, width: 0.6, height: 0.86, depth: 0.6, options: {}, frontFinish: 'oak' },
    };
    const res = await d.put(d.scene([module({ key: 'alt-dolap', run: 'b0', at: 0 }, 'a'), other], [run('b0', d.walls[0]!)]));
    expect(res.status).toBe(400);
    expect(blocks(res.body.details.issues)).toEqual(['RUN_LINE_MIXED']);
  });

  it('three runs are three placements (free plan pinned to 15, whatever PLAN_FREE_USER_PLACEMENTS is)', async () => {
    // The free plan's quota is DB state other suites or runs may have changed: pin it to 15 here and restore it after.
    const free = await t.prisma.planDefinition.findFirstOrThrow({ where: { code: 'user_free' } });
    await t.prisma.planDefinition.update({ where: { id: free.id }, data: { placementQuota: 15 } });
    try {
      await threePlacements();
    } finally {
      await t.prisma.planDefinition.update({ where: { id: free.id }, data: { placementQuota: free.placementQuota } });
    }
  });

  async function threePlacements() {
    const d = await fresh();
    const limit = (await t.http().get(`${api}/users/me`).set(d.as).expect(200)).body.entitlements.placementsPerDesign.limit as number;
    expect(limit).toBeGreaterThanOrEqual(15);
    const runs = [run('r0', d.walls[0]!), run('r1', d.walls[1]!), run('r3', d.walls[3]!, { fixedEnd: 'END' })];
    const members = [
      ...[0, 0.6, 1.2, 1.8].map((at, i) => module({ key: 'alt-dolap', run: 'r0', at }, `r0-${i}`)),
      ...[0.6, 1.2].map((at, i) => module({ key: 'alt-dolap', run: 'r1', at }, `r1-${i}`)),
      ...[0.6, 1.2].map((at, i) => module({ key: 'alt-dolap', run: 'r3', at }, `r3-${i}`)),
    ];
    const chair = (i: number): PlacedItem => ({
      id: `c${i}`, productId: ordinary, variantId: null, assetVersion: 1, position: { x: 1.2 + (i % 4) * 0.5, y: 0, z: 1.0 + Math.floor(i / 4) * 0.45 },
      rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
    });
    // 3 runs + 12 ordinary items = 15 placements (8 modules free): saves. Filling the plan to one over its limit is
    // refused before validation, counting the 3 runs and none of the modules.
    const fits = await d.put(d.scene([...members, ...Array.from({ length: 12 }, (_, i) => chair(i))], runs));
    expect(fits.status, JSON.stringify(fits.body).slice(0, 400)).toBe(200);
    const over = await d.put(d.scene([...members, ...Array.from({ length: limit - 2 }, (_, i) => chair(i))], runs));
    expect([over.status, over.body.code, over.body.details?.used, over.body.details?.limit]).toEqual([403, 'QUOTA_EXCEEDED', limit + 1, limit]);
  }

  it('no capability header is 409; flag off is 422', async () => {
    const d = await fresh();
    const scene = straight(2)(d);
    const before = await d.version();
    const missing = await d.put(scene, {});
    expect([missing.status, missing.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
    flagOn = false;
    try {
      const res = await d.put(scene);
      expect([res.status, res.body.code]).toEqual([422, 'FEATURE_DISABLED']);
    } finally {
      flagOn = true;
    }
    expect(await d.version()).toBe(before);
  });

  it('the public share normalises with the room before filtering, and keeps the runs', async () => {
    const d = await fresh();
    // Two base modules, a 0.72 m wall unit and a taller 0.9 m wall unit that will be unpublished.
    const hidden: PlacedItem = {
      ...module({ key: 'ust-dolap', run: 'w0', at: 1.2 }, 'hidden'), productId: otherLineWallUnit,
      config: { templateRev: 1, width: 0.6, height: 0.9, depth: 0.35, options: {}, frontFinish: 'oak' },
    };
    const scene = d.scene(
      [module({ key: 'alt-dolap', run: 'b0', at: 0 }, 'b0-0'), module({ key: 'alt-dolap', run: 'b0', at: 0.6 }, 'b0-1'), module({ key: 'ust-dolap', run: 'w0', at: 0 }, 'unit'), hidden],
      [run('b0', d.walls[0]!), run('w0', d.walls[0]!, { kind: 'WALL' })],
    );
    await t.prisma.product.update({ where: { id: otherLineWallUnit }, data: { takenDownAt: new Date() } });
    // Written directly with the client's (wrong) cached poses, as a design saved before 03b would hold them.
    await t.prisma.design.update({ where: { id: d.id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    const share = await t.http().post(`${api}/designs/${d.id}/shares`).set(d.as).send({}).expect(201);
    const pub = (await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200)).body;
    expect(pub.design.scene.kitchenRuns).toEqual(scene.kitchenRuns);
    const shown = pub.design.scene.items as PlacedItem[];
    expect(shown.map((i) => i.id)).toEqual(['b0-0', 'b0-1', 'unit']);
    shown.filter((i) => i.anchor === 'FLOOR').forEach((i, n) => {
      expect([i.position.y, i.rotationY]).toEqual([0, 0]);
      expect(i.position.x).toBeCloseTo(0.3 + n * 0.6, 9);
      expect(i.position.z).toBeCloseTo(0.3, 9);
    });
    // m7: the wall run is top-aligned with the hidden 0.9 m unit (top 1.45 + 0.9), derived before the filter dropped it.
    const unit = shown.find((i) => i.id === 'unit')!;
    expect(unit.position.y).toBeCloseTo(1.45 + 0.9 - 0.72, 9);
    expect(unit.wallIndex).toBe(0);
    // Nothing was written.
    expect(SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene)).toEqual(scene);
  });

  // ───────────────────────── §6.3: room edits on unchanged content ─────────────────────────

  type Design = Awaited<ReturnType<typeof fresh>> & { doors: unknown[] };
  type Case = {
    label: string;
    scene: (d: Design) => SceneDocument;
    edit: (d: Design) => Record<string, unknown>;
    codes: string[];
    /** Hand-computed poses the re-save must store (re-derived for the edited room). */
    derived?: (scene: SceneDocument) => void;
    /**
     * Task 61-H (owner, 2026-11-04): a room edit that leaves an item above the ceiling is refused with this code
     * (no "save anyway"), so the design keeps its stored content and stays clean.
     */
    refused?: string;
  };
  const W = (d: Awaited<ReturnType<typeof fresh>>, i: number) => d.walls[i]!;
  const cases: Case[] = [
    {
      label: 'wall shrink → ROOM_BOUNDARY, RUN_OVERFLOW and CORNER_COLLISION at the free corner',
      scene: (d) => d.scene(
        [...[0, 0.6, 1.2, 1.8, 2.8].map((at, i) => module({ key: 'alt-dolap', run: 'b0', at }, `b0-${i}`)), module({ key: 'alt-dolap', run: 'b1', at: 0.6 }, 'b1-0')],
        [run('b0', W(d, 0), { corners: { end: 'b1' } }), run('b1', W(d, 1), { corners: { start: 'b0' } })],
      ),
      edit: () => ({ floorPolygon: [[0, 0], [3.2, 0], [3.2, 3.2], [0, 3.2]] }),
      codes: ['CORNER_COLLISION', 'ROOM_BOUNDARY', 'RUN_OVERFLOW'],
      // Wall 1 now stands at x = 3.2: its member is 0.3 m in from it, 0.6 + 0.3 m along.
      derived: (s) => {
        const b1 = s.items.find((i) => i.id === 'b1-0')!;
        expect(b1.position.x).toBeCloseTo(2.9, 9);
        expect(b1.position.z).toBeCloseTo(0.9, 9);
      },
    },
    {
      label: 'dropped ceiling over a tall unit → VERTICAL_BOUNDARY, RUN_STACK_CONFLICT',
      scene: (d) => d.scene(
        // A 1.3 m end panel under a wall unit (clear by 0.15 m), and a tall unit 1 m along.
        [module({ key: 'yan-panel', run: 'b0', at: 0, height: 1.3 }, 'panel'), module({ key: 'boy-dolap', run: 'b0', at: 1 }, 'tall'),
          module({ key: 'ust-dolap', run: 'w0', at: 0 }, 'unit')],
        [run('b0', W(d, 0)), run('w0', W(d, 0), { kind: 'WALL' })],
      ),
      // A 0.6 m drop over both: the tall unit pokes through, and the wall run's top comes down to 2.0 m onto the panel.
      edit: () => ({ ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 1.7, depth: 0.7, elevation: 0.6 }] }),
      codes: ['RUN_STACK_CONFLICT', 'VERTICAL_BOUNDARY'],
      // 61-H: the tall unit would poke through the drop, so the room edit itself is refused.
      refused: 'ROOM_ITEMS_ABOVE_CEILING',
    },
    {
      label: 'raised area under a base run → STEP_STRADDLE',
      scene: straight(3),
      edit: () => ({ raisedAreas: [{ id: 'step', x: 0, z: 0, width: 0.9, depth: 3.2, elevation: 0.15 }] }),
      codes: ['STEP_STRADDLE'],
      // Base members stand on the floor under their centre: the first two are on the step now.
      derived: (s) => expect(s.items.map((i) => i.position.y)).toEqual([0.15, 0.15, 0]),
    },
    {
      label: 'door added in the span → OPENING_FRAME_COLLISION, DOOR_SWING, RUN_OPENING_CONFLICT',
      scene: straight(3),
      edit: (d) => ({ openings: [...d.doors, { wallIndex: 0, type: 'DOOR', width: 0.8, height: 2.05, sillHeight: 0, offset: 0.8, swing: 'INWARD_LEFT' }] }),
      codes: ['DOOR_SWING', 'OPENING_FRAME_COLLISION', 'RUN_OPENING_CONFLICT'],
    },
    {
      label: 'window added behind a wall unit → WALL_UNIT_OVER_WINDOW',
      scene: (d) => d.scene([module({ key: 'ust-dolap', run: 'w0', at: 1 }, 'unit')], [run('w0', W(d, 0), { kind: 'WALL' })]),
      edit: (d) => ({ openings: [...d.doors, { wallIndex: 0, type: 'WINDOW', width: 0.8, height: 1.0, sillHeight: 1.1, offset: 0.9, swing: 'NONE' }] }),
      codes: ['OPENING_FRAME_COLLISION', 'WALL_UNIT_OVER_WINDOW'],
    },
    {
      label: 'column added → STRUCTURE_COLLISION',
      scene: straight(3),
      edit: () => ({ structures: [{ id: 'column', kind: 'COLUMN', shape: 'RECT', x: 1.0, z: 0.3, width: 0.3, depth: 0.3, rotationY: 0 }] }),
      codes: ['STRUCTURE_COLLISION'],
    },
    {
      label: 'wall id retired with a WALL run → RUN_DETACHED, WALL_PENETRATION',
      scene: (d) => d.scene([module({ key: 'ust-dolap', run: 'w0', at: 2.6 }, 'unit')], [run('w0', W(d, 0), { kind: 'WALL' })]),
      // Wall 0 tilts (its far end 1 m into the room) and gets a new id: the unit keeps its cached pose behind it.
      edit: (d) => ({ floorPolygon: [[0, 0], [4, 1], [4, 3.2], [0, 3.2]], wallIds: ['retired-w0', W(d, 1), W(d, 2), W(d, 3)] }),
      codes: ['ROOM_BOUNDARY', 'RUN_DETACHED', 'WALL_PENETRATION'],
    },
    {
      label: 'corner angle changed (L corner) → CORNER_MISMATCH',
      scene: (d) => d.scene(
        [module({ key: 'alt-dolap', run: 'p', at: 0.9 }, 'p1'), module({ key: 'l-kose-alt', run: 'q', at: 0 }, 'q1')],
        [run('p', W(d, 0), { fixedEnd: 'END', corners: { end: 'q' } }), run('q', W(d, 1), { corners: { start: 'p' } })],
      ),
      edit: () => ({ floorPolygon: [[0, 0], [4, 0], [4 - 3.2 / Math.tan((80 * Math.PI) / 180), 3.2], [0, 3.2]] }),
      codes: ['CORNER_MISMATCH'],
    },
    {
      label: 'corner angle changed (blind corner) → BLIND_CORNER_CLEARANCE',
      scene: (d) => d.scene(
        [module({ key: 'kor-kose-alt', run: 'p', at: 0.06, options: { blindSide: 'R', hinge: 'L' } }, 'p1'), module({ key: 'alt-dolap', run: 'q', at: 0.6 }, 'q1')],
        [run('p', W(d, 0), { fixedEnd: 'END', corners: { end: 'q' } }), run('q', W(d, 1), { corners: { start: 'p' } })],
      ),
      // 86°: the joiner's front plane crosses further out, so the 0.06 m pull no longer clears it.
      edit: () => ({ floorPolygon: [[0, 0], [4, 0], [4 - 3.2 / Math.tan((86 * Math.PI) / 180), 3.2], [0, 3.2]] }),
      codes: ['BLIND_CORNER_CLEARANCE', 'CORNER_COLLISION'],
    },
    {
      label: 'shrink with START and END runs on one wall → RUN_SPAN_OVERLAP',
      scene: (d) => d.scene(
        [...[0, 0.6, 1.2].map((at, i) => module({ key: 'alt-dolap', run: 'a', at }, `a${i}`)), ...[0, 0.6, 1.2].map((at, i) => module({ key: 'alt-dolap', run: 'b', at }, `b${i}`))],
        [run('a', W(d, 0)), run('b', W(d, 0), { fixedEnd: 'END' })],
      ),
      edit: () => ({ floorPolygon: [[0, 0], [3.2, 0], [3.2, 3.2], [0, 3.2]] }),
      codes: ['RUN_SPAN_OVERLAP'],
    },
  ];

  it.each(cases.map((c) => [c.label, c] as const))('%s: GET warns and the unchanged design saves', async (_label, c) => {
    const base = await fresh();
    const d = { ...base, doors: (await base.room()).openings.map(({ id, ...o }) => ({ ...o, id })) };
    const first = await d.put(c.scene(d));
    expect(first.status, JSON.stringify(first.body).slice(0, 600)).toBe(200);
    expect(blocks(first.body.validation.issues)).toEqual([]);
    const before = c.refused ? await d.get() : null;
    const patched = await t.http().patch(`${api}/rooms/${d.roomId}`).set(d.as).send(c.edit(d));
    if (c.refused) {
      expect(patched.status, JSON.stringify(patched.body).slice(0, 400)).toBe(400);
      expect(patched.body.code).toBe(c.refused);
      const unchanged = await d.get();
      expect(blocks(unchanged.body.validation.issues)).toEqual([]);
      expect(unchanged.body.scene).toEqual(before!.body.scene);
      return;
    }
    expect(patched.status, JSON.stringify(patched.body).slice(0, 400)).toBe(200);
    const read = await d.get();
    const warned = codes(read.body.validation.issues);
    for (const code of c.codes) expect(warned, code).toContain(`${code}:WARNING`);
    expect(blocks(read.body.validation.issues)).toEqual([]);
    const resaved = await d.put(SceneDocumentSchema.parse(read.body.scene));
    expect(resaved.status, JSON.stringify(resaved.body).slice(0, 600)).toBe(200);
    expect(resaved.body.version).toBe(read.body.version + 1);
    c.derived?.(SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene));
    for (const code of c.codes) expect(codes(resaved.body.validation.issues), code).toContain(`${code}:WARNING`);
  });

  it('a slot guest on a member moves with it across a room edit (stored as the server re-derives it)', async () => {
    const d = await fresh();
    // Stored at the poses the server derives in the 4 m room: member 0.6 m along wall 1, its guest inside it.
    const host = { ...module({ key: 'alt-dolap', run: 'b1', at: 0.6 }, 'host'), position: { x: 3.7, y: 0, z: 0.9 }, rotationY: -Math.PI / 2 };
    const guest: PlacedItem = {
      id: 'guest', productId: ordinary, variantId: null, assetVersion: 1, position: { x: 3.65, y: 0.1, z: 0.95 }, rotationY: -Math.PI / 2,
      anchor: 'FLOOR', origin: 'MANUAL', slot: { hostItemId: 'host', key: 'k' },
    };
    const scene = d.scene([host, guest], [run('b1', d.walls[1]!)]);
    await t.prisma.design.update({ where: { id: d.id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: 2 } });
    await d.patch({ floorPolygon: [[0, 0], [3.6, 0], [3.6, 3.2], [0, 3.2]] });
    const read = await d.get();
    expect(blocks(read.body.validation.issues)).toEqual([]);
    const resaved = await d.put(SceneDocumentSchema.parse(read.body.scene));
    expect(resaved.status, JSON.stringify(resaved.body).slice(0, 600)).toBe(200);
    const stored = SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene);
    const [h, g] = ['host', 'guest'].map((id) => stored.items.find((i) => i.id === id)!);
    expect(h!.position.x).toBeCloseTo(3.3, 9);
    expect(g!.position.x).toBeCloseTo(3.25, 9);
    expect(g!.position.z).toBeCloseTo(0.95, 9);
    expect(g!.position.y).toBe(0.1);
  });

  it('03d: base and wall runs on a partition face save; a structure PATCH re-derives them; deleting it detaches (WARNING) and saves', async () => {
    const d = await fresh();
    await d.patch({ structures: [{ id: 'p', kind: 'WALL', shape: 'RECT', x: 2, z: 2.0, width: 1.6, depth: 0.1, rotationY: 0 }] });
    const sid = (await d.room()).structures![0]!.id;
    const face = (id: string, kind: 'BASE' | 'WALL'): KitchenRun => ({ id, kind, wall: { structureId: sid, side: 'B' }, fixedEnd: 'START', inset: 0 });
    const scene = d.scene(
      // 03d review m1: the client's rotation (0.4 here) does not matter for a new face run; the server derives it (−z).
      [module({ key: 'alt-dolap', run: 'pb', at: 0 }, 'p1'), module({ key: 'alt-dolap', run: 'pb', at: 0.6 }, 'p2'), module({ key: 'ust-dolap', run: 'pw', at: 0 }, 'p3')],
      [face('pb', 'BASE'), face('pw', 'WALL')],
    );
    const saved = await d.put(scene);
    expect(saved.status, JSON.stringify(saved.body).slice(0, 600)).toBe(200);
    expect(blocks(saved.body.validation.issues)).toEqual([]);
    const at = async () => SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene).items;
    const first = await at();
    // Face B of the partition (axis from x = 1.2 at z = 2.0, 0.1 m thick) looks at −z: p1 at x 1.5, z 1.95 − 0.3.
    expect(first.find((i) => i.id === 'p1')!.position.x).toBeCloseTo(1.5, 9);
    expect(first.find((i) => i.id === 'p1')!.position.z).toBeCloseTo(1.65, 9);
    expect(first.find((i) => i.id === 'p3')!.position.y).toBeCloseTo(1.45, 9);
    expect(first.find((i) => i.id === 'p3')!.wallIndex).toBeUndefined();
    expect(Math.cos(first.find((i) => i.id === 'p1')!.rotationY)).toBeCloseTo(-1, 9);
    // Moving the partition 0.3 m along x: an unchanged re-save stores the members 0.3 m along too.
    await d.patch({ structures: [{ id: sid, kind: 'WALL', shape: 'RECT', x: 2.3, z: 2.0, width: 1.6, depth: 0.1, rotationY: 0 }] });
    const moved = await d.put(SceneDocumentSchema.parse((await d.get()).body.scene));
    expect(moved.status).toBe(200);
    expect((await at()).find((i) => i.id === 'p1')!.position.x).toBeCloseTo(1.8, 9);
    // Deleting the partition detaches both runs: a WARNING after the edit, and the unchanged design saves.
    await d.patch({ structures: [] });
    const read = await d.get();
    expect(codes(read.body.validation.issues).filter((c) => c.startsWith('RUN_DETACHED'))).toEqual(['RUN_DETACHED:WARNING', 'RUN_DETACHED:WARNING', 'RUN_DETACHED:WARNING']);
    expect(blocks(read.body.validation.issues)).toEqual([]);
    expect((await d.put(SceneDocumentSchema.parse(read.body.scene))).status).toBe(200);
  });

  it('the same wall shrink followed by a changed member is a BLOCK', async () => {
    const d = { ...(await fresh()), doors: [] };
    const c = cases[0]!;
    expect((await d.put(c.scene(d))).status).toBe(200);
    await d.patch(c.edit(d));
    const stored = SceneDocumentSchema.parse((await d.get()).body.scene);
    // The overflowing last module moved 5 cm further along: a new geometric key, so its issues block again.
    const moved = { ...stored, items: stored.items.map((i) => (i.id === 'b0-4' ? { ...i, runOffset: 2.85 } : i)) };
    const res = await d.put(moved);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PLACEMENT_BLOCKED');
    expect(blocks(res.body.details.issues)).toEqual(expect.arrayContaining(['ROOM_BOUNDARY', 'RUN_OVERFLOW']));
  });

  // ───────────────────────── CV3-04b: run parts (§7, §9) ─────────────────────────

  const V2 = { 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2' };
  const parts = { plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' }, worktop: { finish: 'oak' } };
  const cornice = { height: 0.06, finish: 'white-matt' };
  /** Three base modules with plinth and oak worktop on wall 0, two wall units with a cornice above them. */
  const partsScene = (d: Awaited<ReturnType<typeof fresh>>, extra: Partial<KitchenRun> = {}) =>
    d.scene(
      [...[0, 0.6, 1.2].map((at, i) => module({ key: 'alt-dolap', run: 'b0', at }, `b0-${i}`)), ...[0, 0.6].map((at, i) => module({ key: 'ust-dolap', run: 'w0', at }, `w0-${i}`))],
      [run('b0', d.walls[0]!, { ...parts, ...extra }), run('w0', d.walls[0]!, { kind: 'WALL', cornice })],
    );
  const EXPECTED_RUN_LINES = [
    {
      runId: 'b0', kind: 'BASE',
      worktop: { finish: 'oak', lengthM: 1.8, areaM2: 1.116, slabs: 1, joints: 0, cornerJoints: 0, cutouts: [] },
      plinth: { finish: 'anthracite-matt', lengthM: 1.8, returns: 1, returnsLengthM: 0.532 },
    },
    { runId: 'w0', kind: 'WALL', cornice: { finish: 'white-matt', lengthM: 1.2, heightM: 0.06, returns: 1, returnsLengthM: 0.332 } },
  ];
  const lineIdOf = async () => (await t.prisma.productConfigTemplate.findFirstOrThrow({ where: { productId: templates.get('alt-dolap')!.productId } })).lineId;

  it('04b: a scene with worktop, plinth and cornice saves; runLines appear in save, check, GET and the share', async () => {
    const d = await fresh();
    const scene = partsScene(d);
    const lineId = await lineIdOf();
    const expected = EXPECTED_RUN_LINES.map((l) => ({ ...l, lineId }));
    const saved = await d.put(scene, V2);
    expect(saved.status, JSON.stringify(saved.body).slice(0, 400)).toBe(200);
    expect(blocks(saved.body.validation.issues)).toEqual([]);
    expect(saved.body.cost.runLines).toEqual(expected);
    // Quantities only: no price and no vendor reach the totals.
    expect([saved.body.cost.total, saved.body.cost.vendors]).toEqual([0, []]);
    const checked = await t.http().post(`${api}/designs/${d.id}/check`).set(d.as).set(V2).send({ scene });
    expect(checked.body.cost.runLines).toEqual(expected);
    expect((await d.get()).body.cost.runLines).toEqual(expected);
    const share = await t.http().post(`${api}/designs/${d.id}/shares`).set(d.as).send({}).expect(201);
    const pub = (await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200)).body;
    expect(pub.design.cost.runLines).toEqual(expected);
    expect(pub.design.scene.kitchenRuns).toEqual(scene.kitchenRuns);
  });

  it('04b: an inquiry snapshot never carries runLines', async () => {
    const d = await fresh();
    const chair: PlacedItem = { id: 'c', productId: ordinary, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    const scene = partsScene(d);
    expect((await d.put({ ...scene, items: [...scene.items, chair] }, V2)).status).toBe(200);
    const opened = await t.http().post(`${api}/inquiries`).set(d.as).send({ productId: ordinary, body: 'Mutfak', designId: d.id }).expect(201);
    const summary = opened.body.messages.at(-1).attachedDesign.summary as Record<string, unknown>;
    expect(summary.lines).toHaveLength(1);
    expect(summary).not.toHaveProperty('runLines');
    expect(summary).not.toHaveProperty('configuredLines');
  });

  /** The key names in a JSON value (any depth, arrays included) that look like a price estimate: estimate*, cardVersion, rateCard*, referencePrice. */
  const estimateKeys = (value: unknown, found: string[] = []): string[] => {
    if (Array.isArray(value)) value.forEach((x) => estimateKeys(x, found));
    else if (value !== null && typeof value === 'object')
      for (const [k, x] of Object.entries(value)) {
        if (/estimate|cardversion|ratecard|referenceprice/i.test(k)) found.push(k);
        estimateKeys(x, found);
      }
    return found;
  };

  it('05a5d: no response or snapshot carries a price estimate (save, check, GET, share, inquiry); the client estimate is display only', async () => {
    const d = await fresh();
    const chair: PlacedItem = { id: 'c', productId: ordinary, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    const scene = partsScene(d);
    const saved = await d.put({ ...scene, items: [...scene.items, chair] }, V2);
    expect(saved.status).toBe(200);
    const checked = await t.http().post(`${api}/designs/${d.id}/check`).set(d.as).set(V2).send({ scene });
    const share = await t.http().post(`${api}/designs/${d.id}/shares`).set(d.as).send({}).expect(201);
    const pub = await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200);
    const opened = await t.http().post(`${api}/inquiries`).set(d.as).send({ productId: ordinary, body: 'Mutfak', designId: d.id }).expect(201);
    const payloads = { save: saved.body, check: checked.body, get: (await d.get()).body, share: share.body, publicShare: pub.body, inquiry: opened.body };
    for (const [name, body] of Object.entries(payloads)) {
      expect([name, estimateKeys(body)]).toEqual([name, []]);
    }
    // The stored inquiry snapshot (Json column) too, not only what the route echoed.
    const stored = await t.prisma.message.findMany({ where: { attachedDesignId: d.id }, select: { attachedSummary: true } });
    expect(stored.length).toBeGreaterThan(0);
    expect(estimateKeys(stored)).toEqual([]);
  });

  it('05a5d: a client-sent estimate is refused (top level, strict DTO) or never stored (inside the scene); nothing is priced from it', async () => {
    const d = await fresh();
    const scene = partsScene(d);
    const before = await d.version();
    const top = await t.http().put(`${api}/designs/${d.id}`).set(d.as).set(V2).send({ scene, baseVersion: before, estimate: { low: 1, mid: 1, high: 1, cardVersion: 'x' } });
    expect(top.status).toBe(400);
    expect(await d.version()).toBe(before);
    const checkTop = await t.http().post(`${api}/designs/${d.id}/check`).set(d.as).set(V2).send({ scene, estimate: { low: 1 } });
    expect(checkTop.status).toBe(400);
    // Inside the scene: SceneDocumentSchema is a non-strict object (it strips unknown keys; only `config`, `slot` and the
    // run/composition shapes are strict), so the save is accepted with 200 and the stored scene has no estimate. If the scene
    // schema ever becomes strict this turns into a 400 and must be changed on purpose.
    const inner = await t.http().put(`${api}/designs/${d.id}`).set(d.as).set(V2).send({ scene: { ...scene, estimate: { low: 1, mid: 1, high: 1, cardVersion: 'x' } }, baseVersion: before });
    expect(inner.status).toBe(200);
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } });
    expect(estimateKeys(row.scene)).toEqual([]);
    expect(estimateKeys(inner.body)).toEqual([]);
  });

  it('04b capability: worktop with a v1-only header is 409; a stored v2 scene saved v1-only is 409; v1+v2 saves', async () => {
    const d = await fresh();
    const before = await d.version();
    const v1only = await d.put(partsScene(d));
    expect([v1only.status, v1only.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
    expect(await d.version()).toBe(before);
    expect((await d.put(partsScene(d), V2)).status).toBe(200);
    // The stored scene needs v2: a v1-only client may not overwrite it, even with a scene without a worktop.
    const plain = await d.put(straight(2)(d));
    expect([plain.status, plain.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
    expect((await d.put(straight(2)(d), V2)).status).toBe(200);
  });

  it('04b flag off: changing a worktop is 422; an unchanged one is not a change', async () => {
    const d = await fresh();
    expect((await d.put(partsScene(d), V2)).status).toBe(200);
    const stored = SceneDocumentSchema.parse((await d.get()).body.scene);
    flagOn = false;
    try {
      const changed = { ...stored, kitchenRuns: stored.kitchenRuns!.map((r) => (r.id === 'b0' ? { ...r, worktop: { finish: 'white-quartz' } } : r)) };
      const res = await d.put(changed, V2);
      expect([res.status, res.body.code]).toEqual([422, 'FEATURE_DISABLED']);
      expect((await d.put(stored, V2)).status).toBe(200);
    } finally {
      flagOn = true;
    }
  });

  it.each([
    ['plinth-on-wall', (d: Awaited<ReturnType<typeof fresh>>) => d.scene([module({ key: 'ust-dolap', run: 'w0', at: 0 }, 'u')], [run('w0', d.walls[0]!, { kind: 'WALL', plinth: parts.plinth })])],
    ['worktop-on-wall', (d: Awaited<ReturnType<typeof fresh>>) => d.scene([module({ key: 'ust-dolap', run: 'w0', at: 0 }, 'u')], [run('w0', d.walls[0]!, { kind: 'WALL', worktop: { finish: 'oak' } })])],
    ['cornice-on-base', (d: Awaited<ReturnType<typeof fresh>>) => d.scene([module({ key: 'alt-dolap', run: 'b0', at: 0 }, 'a')], [run('b0', d.walls[0]!, { cornice })])],
    ['unknown-finish', (d: Awaited<ReturnType<typeof fresh>>) => d.scene([module({ key: 'alt-dolap', run: 'b0', at: 0 }, 'a')], [run('b0', d.walls[0]!, { worktop: { finish: 'marble' } })])],
  ] as const)('04b RUN_PART_INVALID %s is 400 PLACEMENT_BLOCKED', async (reason, make) => {
    const d = await fresh();
    const res = await d.put(make(d), V2);
    expect([res.status, res.body.code]).toEqual([400, 'PLACEMENT_BLOCKED']);
    const issue = res.body.details.issues.find((i: Issue & { details: { reason: string } }) => i.code === 'RUN_PART_INVALID');
    expect([issue.severity, issue.details.reason]).toEqual(['BLOCK', reason]);
  });

  it('04b: a stored finish hidden later re-saves as a WARNING; a new run with a hidden finish is 400', async () => {
    const d = await fresh();
    const scene = partsScene(d, { worktop: { finish: 'black-compact' } });
    expect((await d.put(scene, V2)).status).toBe(200);
    const lineId = await lineIdOf();
    const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId }, select: { options: true } });
    const options = line.options as { worktop: { id: string; hidden?: boolean }[] };
    await t.prisma.configLine.update({
      where: { id: lineId },
      data: { options: { ...options, worktop: options.worktop.map((o) => (o.id === 'black-compact' ? { ...o, hidden: true } : o)) } as unknown as Prisma.InputJsonValue },
    });
    try {
      const stored = SceneDocumentSchema.parse((await d.get()).body.scene);
      const again = await d.put(stored, V2);
      expect(again.status, JSON.stringify(again.body).slice(0, 400)).toBe(200);
      expect(again.body.validation.issues.filter((i: Issue) => i.code === 'RUN_PART_INVALID').map((i: Issue) => i.severity)).toEqual(['WARNING']);
      const other = await fresh();
      const fresh400 = await other.put(partsScene(other, { worktop: { finish: 'black-compact' } }), V2);
      expect([fresh400.status, fresh400.body.code]).toEqual([400, 'PLACEMENT_BLOCKED']);
      // 04b review mn-6: a new run in the same design, with the finish its other run keeps, is still a BLOCK.
      const stored2 = SceneDocumentSchema.parse((await d.get()).body.scene);
      const added = {
        ...stored2,
        items: [...stored2.items, module({ key: 'alt-dolap', run: 'b1', at: 0.6 }, 'b1-0')],
        kitchenRuns: [...stored2.kitchenRuns!, run('b1', d.walls[1]!, { worktop: { finish: 'black-compact' } })],
      };
      const blocked = await d.put(added, V2);
      expect([blocked.status, blocked.body.code]).toEqual([400, 'PLACEMENT_BLOCKED']);
      expect(blocked.body.details.issues.filter((i: Issue & { details: { runId: string } }) => i.code === 'RUN_PART_INVALID').map((i: Issue & { details: { runId: string } }) => [i.details.runId, i.severity]))
        .toEqual([['b0', 'WARNING'], ['b1', 'BLOCK']]);
    } finally {
      await t.prisma.configLine.update({ where: { id: lineId }, data: { options: options as unknown as Prisma.InputJsonValue } });
    }
  });
});
