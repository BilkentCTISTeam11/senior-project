import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../audit/audit.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { STEP_UP_KEY } from '../auth/step-up/step-up.guard';
import { StepUpService } from '../auth/step-up/step-up.service';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { AdminRole, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NOT_ON_PHONE_KEY } from './admin-access';
import { AdminVendorCreditsController } from './admin-vendor-credits.controller';

/** OC-36: who may give credits, through real HTTP requests with the real RolesGuard. The ledger's own rules: `test/vendor-credits.db-check.ts`. */
const VENDOR = '0192f3a4-5b6c-4d8e-9f01-000000000003';
const KEY = '0192f3a4-5b6c-4d8e-9f01-000000000099';

describe('OC-36 admin vendor credits', () => {
  let app: INestApplication;
  const members: Record<string, { role: AdminRole; status: string }> = {
    owner: { role: AdminRole.SUPER_ADMIN, status: 'ACTIVE' }, moderator: { role: AdminRole.MODERATOR, status: 'ACTIVE' }, analyst: { role: AdminRole.ANALYST, status: 'ACTIVE' }, gone: { role: AdminRole.SUPER_ADMIN, status: 'SUSPENDED' },
  };
  const credits = {
    adminGrant: vi.fn(async (_id: string, _input: unknown, inTx: (tx: unknown) => Promise<void>) => { await inTx('tx'); return { granted: true }; }),
    adminTakeBack: vi.fn(async () => ({ taken: true })),
    balance: vi.fn(async () => ({ balance: 60, granted: 40, monthly: 200 })),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const prisma = {
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (members[where.id] ? { role: Role.ADMIN, deletedAt: null, adminMember: members[where.id] } : null)), findMany: vi.fn(async () => []) },
    vendorProfile: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === VENDOR ? { companyName: 'Mağaza', userId: 'u' } : null)), findFirst: vi.fn(async () => null) }, platformVendor: { count: vi.fn(async () => 0) },
    vendorScanGrant: { findMany: vi.fn(async () => []) }, vendorScanSpend: { findMany: vi.fn(async () => []) },
  };
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminVendorCreditsController],
      providers: [{ provide: APP_GUARD, useClass: RolesGuard }, { provide: PrismaService, useValue: prisma }, { provide: VendorScanCreditsService, useValue: credits }, { provide: AuditService, useValue: audit },
        { provide: StepUpService, useValue: { mode: 'off' } }, { provide: AppConfigService, useValue: { mfa: { admin: 'off' }, appAdmin: { areas: [] } } }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.use((req: { user?: unknown; headers: Record<string, string | undefined> }, _res: unknown, next: () => void) => { req.user = { id: req.headers['x-test-user'], role: req.headers['x-test-role'] }; next(); });
    await app.init();
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => vi.clearAllMocks());

  const body = { amount: 40, reason: 'Deneme kredisi', key: KEY };
  const send = (path: 'grants' | 'take-backs', user = 'owner', role = 'ADMIN', payload: object = body, vendor = VENDOR) =>
    request(app.getHttpServer()).post(`/admin/vendors/${vendor}/credits/${path}`).set('x-test-user', user).set('x-test-role', role).send(payload);

  it.each([['vendor', 'VENDOR_USER'], ['someone', 'END_USER'], ['moderator', 'ADMIN'], ['analyst', 'ADMIN'], ['gone', 'ADMIN']])('%s (%s) gets 403 on both writes and nothing is written', async (user, role) => {
    for (const path of ['grants', 'take-backs'] as const) expect((await send(path, user, role)).status).toBe(403);
    expect(credits.adminGrant).not.toHaveBeenCalled();
    expect(credits.adminTakeBack).not.toHaveBeenCalled();
  });

  it('a SUPER_ADMIN gives: the ledger gets the form\'s key and the admin, the audit record is written in its transaction', async () => {
    const res = await send('grants');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ balance: 60, granted: 40, plan: 20, history: [] });
    expect(credits.adminGrant).toHaveBeenCalledWith(VENDOR, { amount: 40, reason: 'Deneme kredisi', actorId: 'owner', operationKey: KEY }, expect.any(Function));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'vendor.credits_grant', actorId: 'owner', targetId: VENDOR, metadata: { amount: 40, key: KEY } }), 'tx');
  });

  it('refuses amounts outside 1..1000, a missing reason or key, and an unknown vendor', async () => {
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 1001 }, { amount: 1.5 }, { reason: '  ' }, { key: 'x' }, { vendorId: 'other' }]) expect((await send('grants', 'owner', 'ADMIN', { ...body, ...bad })).status, JSON.stringify(bad)).toBe(400);
    expect((await send('grants', 'owner', 'ADMIN', body, KEY)).status).toBe(404);
    expect(credits.adminGrant).not.toHaveBeenCalled();
  });

  it('both writes ask for the step-up and the whole section stays off the phone', () => {
    for (const handler of [AdminVendorCreditsController.prototype.grant, AdminVendorCreditsController.prototype.takeBack]) expect(Reflect.getMetadata(STEP_UP_KEY, handler)).toBe('admin.vendor.credits');
    expect(Reflect.getMetadata(NOT_ON_PHONE_KEY, AdminVendorCreditsController)).toBe(true);
  });
});
