import { type INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { PerUserThrottlerGuard } from '../rate-limit/per-user-throttle';
import { TenantGuard } from '../tenancy/tenant.guard';
import { PhotoModelService } from './photo-model.service';
import { VendorModelListController } from './vendor-model-list.controller';
import { VendorModelListStore } from './vendor-model-list.store';

const VENDOR = '3f0c6c1e-5a5e-4c3e-9d63-0a4d2f1b7c11';
const A = '0b9a9a39-3b0e-4d5a-8a63-5c9a3f0c6d21', B = '1c8b8b28-2a1d-4c49-9b52-4b8a2e1b5c12';

describe('OC-37: GET vendor/photo-models', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  const page = vi.fn(async () => ({ items: [], total: 0 }));
  const assertOpen = vi.fn();
  const get = (query = '') => request(server).get(`/vendor/photo-models${query}`);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
      controllers: [VendorModelListController],
      providers: [
        { provide: PhotoModelService, useValue: { assertOpen } }, { provide: VendorModelListStore, useValue: { page } },
      ],
    }).overrideGuard(PerUserThrottlerGuard).useValue({ canActivate: () => true })
      .overrideGuard(TenantGuard).useValue({ canActivate: () => true }).compile();
    app = ref.createNestApplication();
    app.use((req: { user?: unknown; vendor?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: 'u1' }; req.vendorId = VENDOR; req.vendor = { id: VENDOR }; next(); });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });
  afterAll(() => app.close());
  beforeEach(() => { page.mockClear(); assertOpen.mockReset(); });

  it('reads the caller\'s own vendor, 20 rows a page; ids give all their matches on one page', async () => {
    expect((await get()).body).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
    expect(page).toHaveBeenLastCalledWith({ vendorId: VENDOR, page: 1, pageSize: 20 });
    expect((await get(`?productIds=${A},${B}&page=3&pageSize=5`)).status).toBe(200);
    expect(page).toHaveBeenLastCalledWith({ vendorId: VENDOR, page: 1, pageSize: 50, productIds: [A, B] });
    expect(assertOpen).toHaveBeenCalledWith(VENDOR, 'read');
  });

  it('refuses a page out of range, an id that is none, more than 50 ids and a named vendor, before any read', async () => {
    for (const query of ['?page=0', '?pageSize=51', '?productIds=', '?productIds=x', `?productIds=${Array.from({ length: 51 }, () => A).join(',')}`, `?vendorId=${VENDOR}`]) {
      expect((await get(query)).status, query).toBe(400);
    }
    expect(page).not.toHaveBeenCalled();
  });

  it('answers the gate\'s refusal without a read, and is for vendor users only', async () => {
    assertOpen.mockImplementation(() => { throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_UNAVAILABLE' }); });
    expect((await get()).body.code).toBe('PHOTO_MODEL_UNAVAILABLE');
    expect(page).not.toHaveBeenCalled();
    expect(new Reflector().get(ROLES_KEY, VendorModelListController)).toEqual([Role.VENDOR_USER]);
  });
});
