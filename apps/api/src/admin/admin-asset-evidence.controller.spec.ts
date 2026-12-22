import { type INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { CaptureEvidenceService, type EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { AdminRole, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { ADMIN_AREA_KEY, adminMayWrite, READ_ONLY_ROLES } from './admin-access';
import { AdminAssetEvidenceController, EVIDENCE_FRAMES_PER_MINUTE, EVIDENCE_VIEWS_PER_MINUTE } from './admin-asset-evidence.controller';

/**
 * OC-09 A2, through real HTTP requests (no database, no storage): the real `RolesGuard` as the app's guard over a fake
 * membership table, the controller's own role rule, the audited first look, liveness, and the frame response's headers.
 * The evidence service is a stand-in whose liveness is a list this file edits; `readFrame`'s own checks (the set before and
 * after the read, the hash, one object) are tested with the real service in `capture-evidence.service.spec.ts`.
 */
const ROOT = '0192f3a4-5b6c-7d8e-9f01-000000000001';
const CHILD = '0192f3a4-5b6c-7d8e-9f01-000000000002';
const OTHER = '0192f3a4-5b6c-7d8e-9f01-000000000009';
const SURFACE = '0192f3a4-5b6c-7d8e-9f01-00000000000a';
const SET = '0192f3a4-5b6c-7d8e-9f01-0000000000e1';
const FOREIGN_SET = '0192f3a4-5b6c-7d8e-9f01-0000000000e2';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
const LEAK = /evidence\/|https?:\/\/|\.jpg|bucket/i;

type Audit = { actorId: string; action: string; targetType: string; targetId: string; targetLabel: string | null; metadata: unknown; createdAt: Date };

describe('OC-09 A2 admin evidence routes', () => {
  let app: INestApplication;
  let controller: AdminAssetEvidenceController;

  // The admin team: who holds which role (read by RolesGuard on every request, never from the token).
  const members: Record<string, { role: AdminRole; status: 'ACTIVE' | 'DISABLED' }> = {
    super: { role: AdminRole.SUPER_ADMIN, status: 'ACTIVE' },
    moderator: { role: AdminRole.MODERATOR, status: 'ACTIVE' },
    ops: { role: AdminRole.VENDOR_OPS, status: 'ACTIVE' },
    analyst: { role: AdminRole.ANALYST, status: 'ACTIVE' },
    editor: { role: AdminRole.CONTENT_EDITOR, status: 'ACTIVE' },
    disabled: { role: AdminRole.MODERATOR, status: 'DISABLED' },
  };
  const assets: Record<string, { id: string; version: number; productId: string; root: string; product: { kind: string; name: string } }> = {
    [ROOT]: { id: ROOT, version: 3, productId: 'product-1', root: ROOT, product: { kind: 'OBJECT', name: 'Gardırop' } },
    [CHILD]: { id: CHILD, version: 4, productId: 'product-1', root: ROOT, product: { kind: 'OBJECT', name: 'Gardırop' } },
    [OTHER]: { id: OTHER, version: 1, productId: 'product-2', root: OTHER, product: { kind: 'OBJECT', name: 'Sehpa' } },
    [SURFACE]: { id: SURFACE, version: 1, productId: 'product-3', root: SURFACE, product: { kind: 'SURFACE', name: 'Parke' } },
  };
  const set = (id: string, assetId: string): EvidenceSet => ({
    id, productId: assets[assetId]!.productId, assetId, frameCount: 2, consentVersion: 1, uploadedById: 'user-uploader',
    frames: [{ width: 1280, height: 960, bytes: JPEG.length, sha256: 'a'.repeat(64) }, { width: 960, height: 1280, bytes: JPEG.length, sha256: 'b'.repeat(64) }],
    createdAt: new Date('2026-11-14T08:00:00.000Z'), expiresAt: new Date('2026-12-14T08:00:00.000Z'),
  });
  let live: EvidenceSet[] = [];
  let audits: Audit[] = [];
  let clock = Date.parse('2026-11-15T09:00:00.000Z');
  const storage = { enabled: true };
  const rate = { enabled: false };
  const locks: unknown[] = [];

  const forAsset = vi.fn(async (assetId: string) => live.filter((candidate) => candidate.assetId === assets[assetId]?.root));
  const readFrame = vi.fn(async (id: string, frame: number) => {
    const found = live.find((candidate) => candidate.id === id);
    if (!found || !found.frames[frame]) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return { data: JPEG, contentType: 'image/jpeg' as const, width: found.frames[frame]!.width, height: found.frames[frame]!.height };
  });
  const evidence = { get enabled() { return storage.enabled; }, forAsset, readFrame };

  type AuditWhere = { actorId: string; action: string; targetType: string; targetId: { in: string[] } };
  const matching = (where: AuditWhere) => audits
    .filter((row) => row.actorId === where.actorId && row.action === where.action && row.targetType === where.targetType && where.targetId.in.includes(row.targetId))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const client = {
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (members[where.id] ? { role: Role.ADMIN, deletedAt: null, adminMember: members[where.id] } : null)) },
    asset3D: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => assets[where.id] ?? null) },
    adminAuditLog: {
      findMany: vi.fn(async ({ where }: { where: AuditWhere }) => matching(where)),
      findFirst: vi.fn(async ({ where }: { where: AuditWhere }) => matching(where)[0] ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Audit, 'createdAt'> }) => { const row = { ...data, createdAt: new Date(clock += 1000) }; audits.push(row); return row; }),
    },
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => { locks.push(values[0]); return 1; }),
  };
  const prisma = { ...client, $transaction: vi.fn(async <T>(run: (tx: typeof client) => Promise<T>) => run(client)) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminAssetEvidenceController],
      providers: [
        // The app's own role guard, as a global guard, as in `AuthModule`.
        { provide: APP_GUARD, useClass: RolesGuard },
        AuditService,
        { provide: PrismaService, useValue: prisma },
        { provide: CaptureEvidenceService, useValue: evidence },
        { provide: CaptureJudgeService, useValue: { requiredConsentVersion: 1 } },
        { provide: PerUserRateCounter, useValue: new PerUserRateCounter() },
        { provide: AppConfigService, useValue: { isProduction: false, get: () => rate.enabled, mfa: { admin: 'off' }, appAdmin: { areas: [] } } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    // Stands in for the JWT guard: who calls and what their token says. The admin role is never taken from here.
    app.use((req: { user?: unknown; headers: Record<string, string | undefined> }, _res: unknown, next: () => void) => {
      req.user = { id: req.headers['x-test-user'] ?? 'moderator', role: req.headers['x-test-token-role'] ?? 'ADMIN' };
      next();
    });
    // Bound to 127.0.0.1 once (the fix of the part 9 review for the same flake): left to supertest, every request listens on
    // port 0 of `::` and then connects to 127.0.0.1:<port>; under a full parallel run another test process can hold
    // 127.0.0.1 on that port number, and the request reaches ITS app (a 404, or a timeout).
    await app.listen(0, '127.0.0.1');
    controller = moduleRef.get(AdminAssetEvidenceController);
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    live = [set(SET, ROOT), set(FOREIGN_SET, OTHER)];
    audits = [];
    locks.length = 0;
    storage.enabled = true;
    rate.enabled = false;
    forAsset.mockClear(); readFrame.mockClear(); client.adminAuditLog.create.mockClear();
  });

  const as = (user: string, tokenRole = 'ADMIN') => (r: request.Test) => r.set('x-test-user', user).set('x-test-token-role', tokenRole);
  const meta = (user: string, asset = ROOT, tokenRole?: string) => as(user, tokenRole)(request(app.getHttpServer()).get(`/admin/assets/${asset}/evidence`));
  const view = (user: string, asset = ROOT, id = SET, tokenRole?: string) => as(user, tokenRole)(request(app.getHttpServer()).post(`/admin/assets/${asset}/evidence/${id}/view`));
  const frame = (user: string, index: number | string = 0, asset = ROOT, id = SET, tokenRole?: string) =>
    as(user, tokenRole)(request(app.getHttpServer()).get(`/admin/assets/${asset}/evidence/${id}/frames/${index}`));
  const DECIDERS = ['super', 'moderator', 'ops'] as const;

  describe('who may call', () => {
    it('route metadata: admins of the catalog area; the frame GET has 60 a minute per admin, the POST 20', () => {
      const reflector = new Reflector();
      const proto = AdminAssetEvidenceController.prototype;
      for (const handler of [proto.sets, proto.view, proto.frame]) {
        expect(reflector.getAllAndOverride(ROLES_KEY, [handler, AdminAssetEvidenceController])).toEqual([Role.ADMIN]);
        expect(reflector.getAllAndOverride(ADMIN_AREA_KEY, [handler, AdminAssetEvidenceController])).toEqual(['catalog']);
      }
      expect(EVIDENCE_FRAMES_PER_MINUTE).toBe(60);
      expect(Reflect.getMetadata('keyif:per-user-throttle', proto.frame)).toEqual({ limit: 60, ttl: 60_000 });
      expect(Reflect.getMetadata('keyif:per-user-throttle', proto.view)).toEqual({ limit: EVIDENCE_VIEWS_PER_MINUTE, ttl: 60_000 });
      // The view is a non-safe method: that is what makes the role guard refuse a read-only role.
      expect(Reflect.getMetadata('method', proto.view)).toBe(1 /* RequestMethod.POST */);
      expect(Reflect.getMetadata('method', proto.frame)).toBe(0 /* RequestMethod.GET */);
    });

    it('the roles that may see photos are exactly those that may approve or reject a model', () => {
      const may = Object.values(AdminRole).filter((role) => adminMayWrite(role, ['catalog']));
      expect(may.sort()).toEqual([AdminRole.MODERATOR, AdminRole.SUPER_ADMIN, AdminRole.VENDOR_OPS].sort());
      expect(READ_ONLY_ROLES).toEqual([AdminRole.ANALYST]);
      expect(adminMayWrite(undefined, ['catalog'])).toBe(false);
    });

    it.each(['VENDOR_USER', 'END_USER'])('a %s token is refused on every route (403 ROLE_FORBIDDEN) and reaches nothing', async (tokenRole) => {
      audits.push({ actorId: 'vendor-user', action: 'evidence.view', targetType: 'capture_evidence', targetId: SET, targetLabel: null, metadata: {}, createdAt: new Date(clock) });
      for (const send of [() => meta('vendor-user', ROOT, tokenRole), () => view('vendor-user', ROOT, SET, tokenRole), () => frame('vendor-user', 0, ROOT, SET, tokenRole)]) {
        expect((await send().expect(403)).body).toMatchObject({ code: 'ROLE_FORBIDDEN' });
      }
      expect(forAsset).not.toHaveBeenCalled();
      expect(readFrame).not.toHaveBeenCalled();
      expect(client.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('an admin token of someone who is not an admin any more, or whose membership is disabled, is refused', async () => {
      expect((await frame('gone').expect(403)).body).toMatchObject({ code: 'ROLE_FORBIDDEN' });
      for (const send of [() => meta('disabled'), () => view('disabled'), () => frame('disabled')]) expect((await send().expect(403)).body).toMatchObject({ code: 'ADMIN_DISABLED' });
      expect(readFrame).not.toHaveBeenCalled();
    });

    it('an admin role outside the catalog area (CONTENT_EDITOR) is refused on every route (403 ADMIN_AREA_FORBIDDEN)', async () => {
      for (const send of [() => meta('editor'), () => view('editor'), () => frame('editor')]) expect((await send().expect(403)).body).toMatchObject({ code: 'ADMIN_AREA_FORBIDDEN' });
      expect(forAsset).not.toHaveBeenCalled();
    });

    it('the read-only role (ANALYST) reads the metadata, cannot open a set, and gets no frame although the frame route is a GET', async () => {
      const body = (await meta('analyst').expect(200)).body as { canViewFrames: boolean; sets: unknown[] };
      expect(body).toMatchObject({ canViewFrames: false, sets: [{ id: SET, viewedByMe: false }] });
      expect((await view('analyst').expect(403)).body).toMatchObject({ code: 'ADMIN_AREA_FORBIDDEN' });
      expect(audits).toEqual([]);
      expect((await frame('analyst').expect(403)).body).toMatchObject({ code: 'EVIDENCE_ROLE_FORBIDDEN' });
      // Even with a view record under their name (written while they held another role), the role rule still refuses.
      audits.push({ actorId: 'analyst', action: 'evidence.view', targetType: 'capture_evidence', targetId: SET, targetLabel: null, metadata: {}, createdAt: new Date(clock) });
      expect((await frame('analyst').expect(403)).body).toMatchObject({ code: 'EVIDENCE_ROLE_FORBIDDEN' });
      expect(readFrame).not.toHaveBeenCalled();
    });

    it('the handlers refuse a read-only or missing admin role by themselves (were the guard gone, or the POST made a GET)', async () => {
      const res = { end: vi.fn(), setHeader: vi.fn(), removeHeader: vi.fn(), status: vi.fn() };
      for (const adminRole of [AdminRole.ANALYST, AdminRole.CONTENT_EDITOR, undefined]) {
        const admin = { id: 'moderator', role: Role.ADMIN, adminRole } as AuthUser;
        await expect(controller.view(ROOT, SET, admin)).rejects.toMatchObject({ status: 403, response: { code: 'EVIDENCE_ROLE_FORBIDDEN' } });
        await expect(controller.frame(ROOT, SET, 0, admin, res as never)).rejects.toMatchObject({ status: 403, response: { code: 'EVIDENCE_ROLE_FORBIDDEN' } });
      }
      expect(audits).toEqual([]);
      expect(readFrame).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();
    });
  });

  describe('metadata', () => {
    it('lists the live sets of the version with count, purpose, expiry and whether this admin opened them; no photo, key or link', async () => {
      const res = await meta('moderator').expect(200);
      expect(res.body).toEqual({
        storage: 'ON', canViewFrames: true,
        sets: [{
          id: SET, purpose: 'SCAN_FRAMES', createdAt: '2026-11-14T08:00:00.000Z', expiresAt: '2026-12-14T08:00:00.000Z', frameCount: 2, consentVersion: 1, aiUsable: true,
          viewedByMe: false, viewedAt: null,
        }],
      });
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(JSON.stringify(res.body)).not.toMatch(LEAK);
      expect(JSON.stringify(res.body)).not.toContain('sha256');
      expect(readFrame).not.toHaveBeenCalled();
    });

    it('a repaired version shows its root scan\'s set; a version without a live set shows none; storage off is said', async () => {
      expect((await meta('ops', CHILD).expect(200)).body).toMatchObject({ sets: [{ id: SET }] });
      expect(forAsset).toHaveBeenLastCalledWith(CHILD);
      live = [];
      storage.enabled = false;
      expect((await meta('ops').expect(200)).body).toEqual({ storage: 'OFF', canViewFrames: true, sets: [] });
    });

    it('a set below the required consent version is listed as not usable by the AI', async () => {
      live = [{ ...set(SET, ROOT), consentVersion: 0 }];
      expect((await meta('moderator').expect(200)).body).toMatchObject({ sets: [{ consentVersion: 0, aiUsable: false }] });
    });

    it('an unknown version or one of a non-object product is 404', async () => {
      await meta('moderator', '0192f3a4-5b6c-7d8e-9f01-0000000000ff').expect(404);
      await meta('moderator', SURFACE).expect(404);
      await meta('moderator', 'not-a-uuid').expect(400);
    });
  });

  describe('the audited first look', () => {
    it.each(DECIDERS)('%s: no frame before the view (403 EVIDENCE_VIEW_REQUIRED); the view writes one audit record and returns the frame list', async (who) => {
      expect((await frame(who).expect(403)).body).toMatchObject({ code: 'EVIDENCE_VIEW_REQUIRED' });
      expect(readFrame).not.toHaveBeenCalled();

      const first = await view(who).expect(200);
      expect(first.body).toEqual({
        evidenceId: SET, firstView: true, viewedAt: audits[0]!.createdAt.toISOString(), expiresAt: '2026-12-14T08:00:00.000Z',
        frames: [{ index: 0, width: 1280, height: 960, bytes: JPEG.length }, { index: 1, width: 960, height: 1280, bytes: JPEG.length }],
      });
      expect(audits).toEqual([{
        actorId: who, action: 'evidence.view', targetType: 'capture_evidence', targetId: SET, targetLabel: 'Gardırop · v3', reasonCode: null, note: null,
        metadata: { assetId: ROOT, rootAssetId: ROOT, productId: 'product-1', frameCount: 2 }, createdAt: audits[0]!.createdAt,
      }]);
      expect(JSON.stringify([first.body, audits])).not.toMatch(LEAK);
      expect(JSON.stringify(first.body)).not.toContain('sha256');

      await frame(who).expect(200);
      expect((await meta(who).expect(200)).body).toMatchObject({ sets: [{ viewedByMe: true, viewedAt: audits[0]!.createdAt.toISOString() }] });
    });

    it('later presses write nothing and answer with the first look\'s time; the looks of one admin at one set are serialised', async () => {
      const first = (await view('moderator').expect(200)).body as { viewedAt: string };
      const again = (await view('moderator').expect(200)).body;
      expect(again).toMatchObject({ firstView: false, viewedAt: first.viewedAt });
      await Promise.all([view('moderator').expect(200), view('moderator').expect(200)]);
      expect(audits).toHaveLength(1);
      expect(new Set(locks)).toEqual(new Set([`evidence-view:moderator:${SET}`]));
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('each admin has their own first look: one admin\'s record opens nothing for another', async () => {
      await view('moderator').expect(200);
      expect((await frame('ops').expect(403)).body).toMatchObject({ code: 'EVIDENCE_VIEW_REQUIRED' });
      expect((await meta('ops').expect(200)).body).toMatchObject({ sets: [{ viewedByMe: false, viewedAt: null }] });
      expect((await view('ops').expect(200)).body).toMatchObject({ firstView: true });
      expect(audits.map((row) => row.actorId)).toEqual(['moderator', 'ops']);
      await frame('ops').expect(200);
    });

    it('a look through a repaired version is recorded with that version and its root scan', async () => {
      await view('super', CHILD).expect(200);
      expect(audits[0]).toMatchObject({ targetId: SET, targetLabel: 'Gardırop · v4', metadata: { assetId: CHILD, rootAssetId: ROOT, productId: 'product-1' } });
      // The record is per admin and set, not per version: the root's page needs no second one.
      await frame('super', 0, ROOT).expect(200);
      expect((await view('super', ROOT).expect(200)).body).toMatchObject({ firstView: false });
      expect(audits).toHaveLength(1);
    });

    it('review m2: after a size re-check moved the set to a new version, the old record does not count; the next look writes one naming that version', async () => {
      const RECHECKED = '0192f3a4-5b6c-7d8e-9f01-0000000000a5';
      assets[RECHECKED] = { id: RECHECKED, version: 5, productId: 'product-1', root: RECHECKED, product: { kind: 'OBJECT', name: 'Gardırop' } };
      try {
        await view('moderator').expect(200);
        live = [set(SET, RECHECKED), set(FOREIGN_SET, OTHER)];
        expect((await frame('moderator', 0, RECHECKED).expect(403)).body).toMatchObject({ code: 'EVIDENCE_VIEW_REQUIRED' });
        expect((await meta('moderator', RECHECKED).expect(200)).body).toMatchObject({ sets: [{ id: SET, viewedByMe: false, viewedAt: null }] });
        expect((await view('moderator', RECHECKED).expect(200)).body).toMatchObject({ firstView: true });
        expect(audits.map((row) => [row.targetId, row.targetLabel, (row.metadata as { rootAssetId: string }).rootAssetId]))
          .toEqual([[SET, 'Gardırop · v3', ROOT], [SET, 'Gardırop · v5', RECHECKED]]);
        await frame('moderator', 0, RECHECKED).expect(200);
        expect((await view('moderator', RECHECKED).expect(200)).body).toMatchObject({ firstView: false });
        expect(audits).toHaveLength(2);
      } finally {
        delete assets[RECHECKED];
      }
    });

    it('a set that dies between the first check and the lock (approved, withdrawn) is 404 and is not recorded: it is read again under the lock', async () => {
      forAsset.mockImplementationOnce(async () => [set(SET, ROOT)]);
      live = [];
      expect((await view('moderator').expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
      expect(audits).toEqual([]);
      expect(client.adminAuditLog.create).not.toHaveBeenCalled();
      // The second read is the one after the advisory lock.
      expect(forAsset).toHaveBeenCalledTimes(2);
      expect(locks).toEqual([`evidence-view:moderator:${SET}`]);
    });

    it('a look at a set that is not live, or not this version\'s, is 404 and is not recorded; storage off is 503 and not recorded', async () => {
      expect((await view('moderator', ROOT, FOREIGN_SET).expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
      await view('moderator', OTHER, SET).expect(404);
      await view('moderator', SURFACE, SET).expect(404);
      live = [];
      await view('moderator').expect(404);
      live = [set(SET, ROOT)];
      storage.enabled = false;
      expect((await view('moderator').expect(503)).body).toMatchObject({ code: 'EVIDENCE_STORAGE_UNAVAILABLE' });
      expect(audits).toEqual([]);
    });
  });

  describe('a frame', () => {
    beforeEach(async () => { await view('moderator').expect(200); readFrame.mockClear(); });

    it('is the JPEG bytes of one frame, read once, with private no-store headers, a length, and no validator, key or link', async () => {
      const res = await frame('moderator', 1).expect(200);
      expect(Buffer.isBuffer(res.body) && (res.body as Buffer).equals(JPEG)).toBe(true);
      expect(readFrame.mock.calls).toEqual([[SET, 1]]);
      expect(res.headers).toMatchObject({
        'content-type': 'image/jpeg', 'content-length': String(JPEG.length), 'cache-control': 'private, no-store',
        'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline',
      });
      for (const absent of ['etag', 'last-modified', 'location', 'expires']) expect(res.headers).not.toHaveProperty(absent);
      expect(JSON.stringify(res.headers)).not.toMatch(LEAK);
    });

    it('of a set that expired, was withdrawn or whose product was deleted (no longer live) is 404, for every frame', async () => {
      live = [];
      for (const index of [0, 1]) expect((await frame('moderator', index).expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
      expect(readFrame).not.toHaveBeenCalled();
    });

    it('of a set that dies between the check and the read is 404 (readFrame looks again); no partial image is sent', async () => {
      readFrame.mockImplementationOnce(async () => { throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' }); });
      const res = await frame('moderator').expect(404);
      expect(res.headers['content-type']).toMatch(/json/);
      expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    });

    it('of another version\'s set is 404, in both directions, even for an admin who opened that set', async () => {
      await view('moderator', OTHER, FOREIGN_SET).expect(200);
      await frame('moderator', 0, ROOT, FOREIGN_SET).expect(404);
      await frame('moderator', 0, OTHER, SET).expect(404);
      await frame('moderator', 0, SURFACE, SET).expect(404);
      expect(readFrame).not.toHaveBeenCalled();
      await frame('moderator', 0, OTHER, FOREIGN_SET).expect(200);
    });

    it('every error of the frame route is private no-store and carries no validator, whoever refused it (guard, pipe, handler, throttle)', async () => {
      const errors: [string, () => request.Test, number, string][] = [
        ['a vendor token (role guard)', () => frame('vendor-user', 0, ROOT, SET, 'VENDOR_USER'), 403, 'ROLE_FORBIDDEN'],
        ['an admin outside the area (role guard)', () => frame('editor'), 403, 'ADMIN_AREA_FORBIDDEN'],
        ['a read-only role (handler)', () => frame('analyst'), 403, 'EVIDENCE_ROLE_FORBIDDEN'],
        ['no view record (handler)', () => frame('ops'), 403, 'EVIDENCE_VIEW_REQUIRED'],
        ['another version\'s set', () => frame('moderator', 0, OTHER, SET), 404, 'NOT_FOUND'],
        ['a frame outside the set (service)', () => frame('moderator', 7), 404, 'NOT_FOUND'],
        ['a bad frame number (pipe)', () => frame('moderator', 'first'), 400, 'BAD_REQUEST'],
      ];
      for (const [label, send, status, code] of errors) {
        const res = await send().set('If-None-Match', '*').expect(status);
        expect(res.body, label).toMatchObject({ statusCode: status, code });
        expect(res.headers['content-type'], label).toMatch(/application\/json/);
        expect(res.headers['cache-control'], label).toBe('private, no-store');
        for (const absent of ['etag', 'last-modified']) expect(res.headers, label).not.toHaveProperty(absent);
      }
      live = [];
      const dead = await frame('moderator').expect(404);
      expect(dead.headers['cache-control']).toBe('private, no-store');
      expect(dead.headers).not.toHaveProperty('etag');
      rate.enabled = true;
      for (let i = 0; i < EVIDENCE_FRAMES_PER_MINUTE; i++) await frame('super');
      const throttled = await frame('super').expect(429);
      expect(throttled.headers['cache-control']).toBe('private, no-store');
      expect(throttled.headers['retry-after']).toBeDefined();
      expect(throttled.headers).not.toHaveProperty('etag');
    });

    it('outside the set is 404; a frame number that is not a number is 400', async () => {
      await frame('moderator', 2).expect(404);
      await frame('moderator', 'first').expect(400);
      await request(app.getHttpServer()).get(`/admin/assets/${ROOT}/evidence/not-a-uuid/frames/0`).set('x-test-user', 'moderator').expect(400);
    });

    it('is throttled at 60 a minute per admin, not per address', async () => {
      rate.enabled = true;
      for (let i = 0; i < EVIDENCE_FRAMES_PER_MINUTE; i++) await frame('moderator').expect(200);
      const refused = await frame('moderator').expect(429);
      expect(refused.headers['retry-after']).toBeDefined();
      // Another admin behind the same address has their own budget.
      await view('ops').expect(200);
      await frame('ops').expect(200);
    });
  });
});

describe('OC-09 A2: frame bytes reach a client from one file only', () => {
  const src = join(__dirname, '..');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : files(path);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });
  const users = (pattern: RegExp) => files(src).filter((path) => pattern.test(readFileSync(path, 'utf8'))).map((path) => path.slice(src.length + 1)).sort();

  it('`readFrame` is called by the admin evidence controller and the vendor\'s product-photo proxy alone; the scan-frame vendor routes send no image', () => {
    // OC-10a D3/D8 (asked for after part 10): the vendor's own users read one photo of their product's LIVE photo set
    // (`GET vendor/products/:id/photo-set/photos/:index`); the set is found by the product, never by an id from the client.
    expect(users(/\.readFrame\(/)).toEqual(['admin/admin-asset-evidence.controller.ts', 'capture-evidence/product-photo-set.controller.ts']);
    const proxy = readFileSync(join(src, 'capture-evidence/product-photo-set.controller.ts'), 'utf8');
    expect(proxy.match(/\.readFrame\(/g)).toHaveLength(1);
    expect(proxy).toMatch(/const set = await this\.sets\.liveSetOfProduct\(product\.id\);[\s\S]{0,200}this\.evidence\.readFrame\(set\.id, index\)/);
    // OC-10a part 7: the photo-model controller sends a version's RENDERS (review bucket) to the product's vendor with the same
    // helper. It reads no evidence: the lines below still hold for it.
    // OC-10a part 10: the admin's photo-model controller sends the accepted version's renders and GLB (review bucket) with the
    // same helpers, to the roles that may decide on models. It reads no evidence either.
    expect(users(/sendPrivateImage\(/)).toEqual([
      'admin/admin-asset-evidence.controller.ts', 'capture-evidence/product-photo-set.controller.ts', 'common/private-image.response.ts',
      'photo-model/admin-asset-photo-model.controller.ts', 'photo-model/photo-model.controller.ts',
    ]);
    // Review of part 7, minor 15: the model-file helper has one caller too, the photo-model controller (a version's GLB from
    // the review bucket). A new caller of either helper must be looked at before it ships.
    expect(users(/sendPrivateModel\(/)).toEqual(['common/private-image.response.ts', 'photo-model/admin-asset-photo-model.controller.ts', 'photo-model/photo-model.controller.ts']);
    for (const path of ['photo-model/photo-model.controller.ts', 'photo-model/admin-asset-photo-model.controller.ts', 'photo-model/photo-model-admin-review.ts']) {
      expect(readFileSync(join(src, path), 'utf8'), path).not.toMatch(/readFrame|getEvidence|EvidenceStorage/);
    }
    // The storage read itself has one caller: the evidence service (`readFrames` and `readFrame`). Nothing else can fetch a frame.
    expect(users(/\bgetEvidence\(/)).toEqual(['capture-evidence/capture-evidence.service.ts', 'storage/evidence-storage.service.ts']);
    expect(users(/\.getEvidence\(/)).toEqual(['capture-evidence/capture-evidence.service.ts']);
    // `readFrames` (the whole set) stays in process: the judge's runner, never a controller.
    expect(users(/\.readFrames\(/).filter((path) => /controller/.test(path))).toEqual([]);
    for (const path of files(join(src, 'capture-evidence')).filter((file) => /controller\.ts$/.test(file) && !file.endsWith('product-photo-set.controller.ts'))) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/@Res\(|StreamableFile|image\/jpeg'\)|readFrame/);
    }
  });
});
