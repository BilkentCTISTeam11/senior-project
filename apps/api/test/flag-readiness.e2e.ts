import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, SceneDocumentSchema, type CurtainRail, type SceneDocument } from '@keyif/scene-schema';
import { AppConfigService } from '../src/config/app-config.service';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Each case registers throw-away users; the registration throttle (5/min) is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * Flag readiness 2026-12-01 (docs/ops/flag-readiness-2026-12-01.md): the on-mode life cycle of MATERIAL_COLOR_ENABLED and
 * CURTAIN_LAYERS_ENABLED against a real database, from the user's side. With the flag on: save, reload, copy to another
 * account (the copy keeps the content). With the flag off again: the stored design still loads with its content, an
 * unchanged save and a removal still work, new content is refused cleanly (422 FEATURE_DISABLED naming the flag), a copy is
 * refused, and nothing on the stored row is rewritten. Plus the migration check: the database is at the repo's migration head
 * and the content lives in the existing `designs.scene` JSON, so switching a flag needs no migration. MODULAR_ENABLED's
 * real-provider life cycle is in modular-systems.e2e.ts ("flag readiness"). The flags are switched per test on the app's own
 * config instance (as the guard suites do), so the suite gives the same result whatever the environment sets.
 */
describe('flag readiness: material colour and curtain layers, on and off again', () => {
  let t: TestApp;
  const users: string[] = [];
  const path = '/api/v1';
  const KEYS = { 'X-Scene-Capabilities': 'curtain-layers-v1,material-color-v1' };
  const flags = { MATERIAL_COLOR_ENABLED: false, CURTAIN_LAYERS_ENABLED: false };

  const coloured = (roomId: string, floorHex = '#aa3300'): SceneDocument => {
    const base = emptyScene(roomId);
    return SceneDocumentSchema.parse({
      ...base,
      floor: { ...base.floor, colorHex: floorHex },
      walls: [{ wallIndex: 0, material: { ...base.defaultWall, colorHex: '#336699' } }],
    });
  };
  const rail = (layers?: { itemId?: string; open?: number }[]): CurtainRail => ({
    id: 'r1', wallIndex: 0, offset: 1, length: 1.5, height: 2.25, ...(layers ? { layers } : {}),
  });
  const layered = (roomId: string, layers: { itemId?: string; open?: number }[] = [{ itemId: 'a' }, {}]): SceneDocument =>
    SceneDocumentSchema.parse({ ...emptyScene(roomId), curtainRails: [rail(layers)] });

  const newUser = async () => {
    const user = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
    return user.accessToken;
  };
  /** A new free user with one 8 x 8 room and one empty design. */
  const fresh = async () => {
    const token = await newUser();
    const roomId = (await t.http().post(`${path}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const id = (await t.http().post(`${path}/designs`).set(bearer(token)).send({ roomId, name: 'Flag readiness' }).expect(201)).body.id as string;
    const put = (scene: SceneDocument, baseVersion: number, headers: Record<string, string> = KEYS) =>
      t.http().put(`${path}/designs/${id}`).set(bearer(token)).set(headers).send({ scene, baseVersion });
    const get = () => t.http().get(`${path}/designs/${id}`).set(bearer(token)).expect(200);
    const row = () => t.prisma.design.findUniqueOrThrow({ where: { id }, select: { scene: true, version: true, updatedAt: true } });
    return { id, roomId, token, put, get, row };
  };
  /** Accepts a copy invite of design `d` as a new user: the response and, when it worked, the copy as that user reads it. */
  const copy = async (d: { id: string; token: string }) => {
    const invite = await t.http().post(`${path}/designs/${d.id}/copy-invites`).set(bearer(d.token)).expect(201);
    const token = await newUser();
    const res = await t.http().post(`${path}/copy-invites/${invite.body.code}/accept`).set(bearer(token));
    const read = res.status < 300 ? (await t.http().get(`${path}/designs/${res.body.designId}`).set(bearer(token)).expect(200)).body : null;
    return { res, read };
  };

  beforeAll(async () => {
    t = await createTestApp();
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key in flags ? flags[key as keyof typeof flags] : get(key))) as typeof config.get;
  });
  beforeEach(() => {
    flags.MATERIAL_COLOR_ENABLED = false;
    flags.CURTAIN_LAYERS_ENABLED = false;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  describe('MATERIAL_COLOR_ENABLED', () => {
    it('on: a floor and a wall colour save, reload as saved, and the features say on', async () => {
      flags.MATERIAL_COLOR_ENABLED = true;
      const d = await fresh();
      const saved = await d.put(coloured(d.roomId), 1).expect(200);
      expect(saved.body.features.materialColor).toBe(true);
      const read = (await d.get()).body;
      expect(read.features.materialColor).toBe(true);
      expect(read.scene.floor.colorHex).toBe('#aa3300');
      expect(read.scene.walls).toEqual([{ wallIndex: 0, material: expect.objectContaining({ colorHex: '#336699' }) }]);
      // A changed colour is an ordinary edit while the flag is on.
      await d.put(coloured(d.roomId, '#00aa00'), 2).expect(200);
      expect(((await d.row()).scene as { floor: { colorHex?: string } }).floor.colorHex).toBe('#00aa00');
    });

    it('on: a copy to another account keeps the colours', async () => {
      flags.MATERIAL_COLOR_ENABLED = true;
      const d = await fresh();
      await d.put(coloured(d.roomId), 1).expect(200);
      const { res, read } = await copy(d);
      expect(res.status).toBeLessThan(300);
      expect(read.scene.floor.colorHex).toBe('#aa3300');
      expect(read.scene.walls[0].material.colorHex).toBe('#336699');
    });

    it('off again: the coloured design still loads unchanged, saves unchanged and can drop a colour; a new colour and a copy are refused cleanly', async () => {
      flags.MATERIAL_COLOR_ENABLED = true;
      const d = await fresh();
      await d.put(coloured(d.roomId), 1).expect(200);
      const before = await d.row();

      flags.MATERIAL_COLOR_ENABLED = false;
      const read = (await d.get()).body;
      expect(read.features.materialColor).toBe(false);
      expect(read.scene.floor.colorHex).toBe('#aa3300');
      expect(read.scene.walls[0].material.colorHex).toBe('#336699');
      // Reading with the flag off rewrites nothing on the stored row.
      expect(await d.row()).toEqual(before);

      // A new or changed colour: 422 FEATURE_DISABLED naming the feature and the flag, nothing written.
      const refused = await d.put(coloured(d.roomId, '#00aa00'), 2);
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' } });
      expect((await d.row()).version).toBe(2);

      // The unchanged design saves (e.g. after moving furniture), and removing a colour is always allowed.
      await d.put(coloured(d.roomId), 2).expect(200);
      const plainFloor = { ...coloured(d.roomId), floor: emptyScene(d.roomId).floor };
      const removed = await d.put(SceneDocumentSchema.parse(plainFloor), 3).expect(200);
      expect(removed.body.scene.floor.colorHex).toBeUndefined();
      expect(removed.body.scene.walls[0].material.colorHex).toBe('#336699');

      // A copy of a design that still holds a colour is refused while the flag is off.
      const { res } = await copy(d);
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'material-color-v1' } });
    });

    it('a client that does not declare material-color-v1 cannot overwrite a coloured design (409), flag on or off', async () => {
      flags.MATERIAL_COLOR_ENABLED = true;
      const d = await fresh();
      await d.put(coloured(d.roomId), 1).expect(200);
      for (const on of [true, false]) {
        flags.MATERIAL_COLOR_ENABLED = on;
        const res = await d.put(SceneDocumentSchema.parse(emptyScene(d.roomId)), 2, {});
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['material-color-v1'] } });
      }
      expect((await d.row()).version).toBe(2);
    });
  });

  describe('CURTAIN_LAYERS_ENABLED', () => {
    it('on: a copy to another account keeps the layers', async () => {
      flags.CURTAIN_LAYERS_ENABLED = true;
      const d = await fresh();
      await d.put(layered(d.roomId), 1).expect(200);
      expect((await d.get()).body.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
      const { res, read } = await copy(d);
      expect(res.status).toBeLessThan(300);
      expect(read.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
    });

    it('off again: a design layered while on loads unchanged and saves unchanged; a new layer is refused cleanly; clearing layers works', async () => {
      flags.CURTAIN_LAYERS_ENABLED = true;
      const d = await fresh();
      await d.put(layered(d.roomId), 1).expect(200);
      const before = await d.row();

      flags.CURTAIN_LAYERS_ENABLED = false;
      const read = (await d.get()).body;
      expect(read.features.curtainLayers).toBe(false);
      expect(read.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
      expect(await d.row()).toEqual(before);

      const grown = await d.put(layered(d.roomId, [{ itemId: 'a' }, {}, {}]), 2);
      expect(grown.status).toBe(422);
      expect(grown.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'curtain-layers-v1', flag: 'CURTAIN_LAYERS_ENABLED' } });
      expect((await d.row()).version).toBe(2);

      await d.put(layered(d.roomId), 2).expect(200);
      const cleared = await d.put(SceneDocumentSchema.parse({ ...emptyScene(d.roomId), curtainRails: [rail()] }), 3).expect(200);
      expect(cleared.body.scene.curtainRails[0].layers).toBeUndefined();
    });
  });

  describe('migration check', () => {
    it('every repo migration is applied, and the feature content lives in the existing designs.scene JSON column', async () => {
      const dir = join(__dirname, '../prisma/migrations');
      const repo = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
      const applied = await t.prisma.$queryRawUnsafe<{ migration_name: string }[]>(
        'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
      );
      // Every repo migration is applied (the migration chain job owns drift and order).
      const done = new Set(applied.map((r) => r.migration_name));
      expect(repo.filter((name) => !done.has(name))).toEqual([]);
      const column = await t.prisma.$queryRawUnsafe<{ data_type: string }[]>(
        "SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'designs' AND column_name = 'scene'",
      );
      expect(column).toEqual([{ data_type: 'jsonb' }]);
      // MODULAR_ENABLED's systems were created by an existing migration (20261104140000_mod_modular_systems).
      const tables = await t.prisma.$queryRawUnsafe<{ table_name: string }[]>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'modular_system%' ORDER BY table_name",
      );
      expect(tables.map((r) => r.table_name)).toEqual(['modular_system_products', 'modular_system_revs', 'modular_systems']);
    });

    it('switching both flags on, saving, and switching them off changes no table or column', async () => {
      const shape = async () =>
        t.prisma.$queryRawUnsafe<{ table_name: string; column_name: string; data_type: string }[]>(
          'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, column_name',
        );
      const before = await shape();
      flags.MATERIAL_COLOR_ENABLED = true;
      flags.CURTAIN_LAYERS_ENABLED = true;
      const d = await fresh();
      const scene = SceneDocumentSchema.parse({ ...coloured(d.roomId), curtainRails: [rail([{ itemId: 'a' }, {}])] });
      await d.put(scene as SceneDocument, 1).expect(200);
      flags.MATERIAL_COLOR_ENABLED = false;
      flags.CURTAIN_LAYERS_ENABLED = false;
      const read = (await d.get()).body;
      expect(read.scene.floor.colorHex).toBe('#aa3300');
      expect(read.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
      expect(await shape()).toEqual(before);
    });
  });
});
