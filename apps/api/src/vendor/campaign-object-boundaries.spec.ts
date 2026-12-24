import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { CampaignStatus, CampaignType } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { VendorCampaignsController } from './vendor-campaigns.controller';

const user = { id: 'actor', email: 'unit@example.test', role: 'VENDOR_USER' } as AuthUser;
const req = { method: 'POST', originalUrl: '/api/v1/vendor/campaigns/campaign/publish' } as Request;
const product = (id = 'good', kind: unknown = 'OBJECT') => ({
  id, kind, name: id, status: 'ACTIVE', stock: 5, vendorId: 'vendor', deletedAt: null, takenDownAt: null, images: [{ id: 'image' }],
});
const association = (value: ReturnType<typeof product>) => ({ productId: value.id, product: value });
const campaign = () => ({
  id: 'campaign', vendorId: 'vendor', name: 'Campaign', status: CampaignStatus.DRAFT as CampaignStatus,
  type: CampaignType.COLLECTION as CampaignType, startsAt: null as Date | null, endsAt: null as Date | null,
  adminNote: null, products: [association(product())],
});
function setup(current = campaign(), inventory = [product()]) {
  const prisma = {
    campaign: {
      findUnique: vi.fn().mockResolvedValue(current), findMany: vi.fn().mockResolvedValue([current]),
      create: vi.fn(async ({ data }) => ({ ...current, ...data,
        products: data.products.create.map(({ productId }: { productId: string }) => association(inventory.find(p => p.id === productId)!)),
      })),
      update: vi.fn(async ({ data }) => ({ ...current, ...data,
        products: data.products ? data.products.create.map(({ productId }: { productId: string }) => association(inventory.find(p => p.id === productId)!)) : current.products,
      })),
      delete: vi.fn(),
    },
    // This controlled adapter honors the count predicate, proving whole-input rejection behavior.
    product: { count: vi.fn(async ({ where }) => inventory.filter(p =>
      where.id.in.includes(p.id) && p.vendorId === where.vendorId && p.deletedAt === null && (!where.kind || p.kind === where.kind)).length),
      findMany: vi.fn(async ({ where }) => (where.id.in as string[]).map((id) => ({ id, vendor: { slug: 'vendor' }, catalogSourceModel: null,
        catalogSourceProduct: id.startsWith('abo') ? { source: 'abo' } : null }))) },
    campaignProduct: { deleteMany: vi.fn() }, tenantAccessLog: { create: vi.fn().mockResolvedValue({}) },
    interactionEvent: { count: vi.fn().mockResolvedValue(7) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const controller = new VendorCampaignsController(prisma as unknown as PrismaService, new TenantService(prisma as unknown as PrismaService));
  return { controller, prisma };
}
const input = (productIds = ['good'], type: CampaignType = 'COLLECTION') => ({ name: 'Repaired', type, productIds });
function noWrites(prisma: ReturnType<typeof setup>['prisma']) {
  expect(prisma.campaign.create).not.toHaveBeenCalled(); expect(prisma.campaign.update).not.toHaveBeenCalled();
  expect(prisma.campaign.delete).not.toHaveBeenCalled(); expect(prisma.campaignProduct.deleteMany).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
}
beforeEach(() => { vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

describe('new campaign proposed product identities', () => {
  it.each([
    ['unsupported', product('bad', 'SURFACE')], ['missing kind', { ...product('bad'), kind: undefined }],
    ['foreign', { ...product('bad'), vendorId: 'foreign' }],
  ])('rejects a whole mixed %s create/update before relationship/status writes', async (_reason, bad) => {
    const { controller, prisma } = setup(campaign(), [product(), bad]);
    await expect(controller.create('vendor', input(['good', 'bad']))).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCTS_INVALID' } });
    await expect(controller.update('vendor', 'campaign', input(['good', 'bad']), user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCTS_INVALID' } });
    noWrites(prisma);
  });

  it('refuses unknown inputs but keeps draft OBJECT membership and deduplication policy', async () => {
    const { controller, prisma } = setup(campaign(), [{ ...product(), status: 'DRAFT' }]);
    await expect(controller.create('vendor', input(['unknown']))).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCTS_INVALID' } });
    expect(prisma.campaign.create).not.toHaveBeenCalled();
    const created = await controller.create('vendor', input(['good', 'good']));
    expect(created.products).toHaveLength(1); expect(created.products[0]?.hiddenReason).toBe('notPublished');
  });
});

describe('every retained member is checked before campaign publication', () => {
  it.each([CampaignType.COLLECTION, CampaignType.EDITORS_PICK, CampaignType.STORE_PROMO])('blocks ACTIVE unsupported retained member in %s without deleting or reducing members', async type => {
    const current = { ...campaign(), type, products: [association(product()), association(product('bad', 'SURFACE'))] };
    const { controller, prisma } = setup(current);
    await expect(controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCTS_INVALID' } });
    noWrites(prisma); expect(current.products).toHaveLength(2); expect(current.status).toBe('DRAFT');
  });

  it('does not treat missing retained kind as OBJECT', async () => {
    const current = { ...campaign(), products: [association({ ...product(), kind: undefined })] };
    const { controller, prisma } = setup(current);
    await expect(controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCTS_INVALID' } }); noWrites(prisma);
  });

  it('preserves campaign-state/date checks before retained-kind rejection', async () => {
    const current = { ...campaign(), products: [association(product('bad', 'SURFACE'))] };
    const locked = setup({ ...current, status: 'SCHEDULED' });
    await expect(locked.controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_LOCKED' } }); noWrites(locked.prisma);
    const expired = setup({ ...current, endsAt: new Date('2000-01-01') });
    await expect(expired.controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_DATES' } }); noWrites(expired.prisma);
  });

  it.each([
    { ...product(), status: 'DRAFT' }, { ...product(), deletedAt: new Date() }, { ...product(), takenDownAt: new Date() },
  ])('retains CAMPAIGN_PRODUCT_NOT_LIVE for an ordinary nonlive OBJECT', async value => {
    const { controller, prisma } = setup({ ...campaign(), products: [association(value as ReturnType<typeof product>)] });
    await expect(controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'CAMPAIGN_PRODUCT_NOT_LIVE' } }); noWrites(prisma);
  });

  it.each([CampaignType.COLLECTION, CampaignType.EDITORS_PICK, CampaignType.STORE_PROMO])('GENEL-16: refuses a display product (ABO) in %s', async type => {
    const { controller, prisma } = setup({ ...campaign(), type, products: [association(product()), association(product('abo-sofa'))] });
    await expect(controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'PRODUCT_DISPLAY_ONLY' } }); noWrites(prisma);
  });

  it.each([
    [CampaignType.COLLECTION, CampaignStatus.SCHEDULED], [CampaignType.EDITORS_PICK, CampaignStatus.PENDING_REVIEW], [CampaignType.STORE_PROMO, CampaignStatus.SCHEDULED],
  ])('preserves ordinary %s publication result %s without new image/stock policy', async (type, expected) => {
    const current = { ...campaign(), type, products: type === 'STORE_PROMO' ? [] : [association({ ...product(), images: [], stock: 0 })] };
    const { controller } = setup(current);
    const result = await controller.publish('vendor', 'campaign', user, req);
    expect(result.status).toBe(expected);
    if (type === 'STORE_PROMO') expect(result.visibility).toBe(100);
    else expect(result.products[0]?.hiddenReason).toBe('noImage');
  });
});

describe('retained campaign repair metadata, cleanup and audit', () => {
  const malformed = () => ({ ...campaign(), products: [association(product()), association(product('bad', 'SURFACE'))] });

  it('keeps safe id/name metadata but marks unsupported products notPublished in one/overview', async () => {
    const { controller } = setup({ ...malformed(), status: 'SCHEDULED' });
    const one = await controller.one('vendor', 'campaign', user, req);
    expect(one.products).toEqual([{ id: 'good', name: 'good', hiddenReason: null }, { id: 'bad', name: 'bad', hiddenReason: 'notPublished' }]);
    expect(one.visibility).toBe(50);
    const overview = await controller.overview('vendor');
    expect(overview.items[0]?.products).toEqual(one.products); expect(overview.stats.active).toBe(1);
    expect(overview.interactions).toEqual({ views: 7, favourites: 7, placements: 7, leads: 7 });
  });

  it('preserves STORE_PROMO visibility=100 and existing metadata statistics even with repairable associations', async () => {
    const { controller, prisma } = setup({ ...malformed(), type: 'STORE_PROMO', status: 'SCHEDULED' });
    const result = await controller.overview('vendor');
    expect(result.items[0]?.visibility).toBe(100); expect(result.items[0]?.products[1]?.hiddenReason).toBe('notPublished');
    expect(result.stats.views).toBe(7);
    expect(prisma.interactionEvent.count).toHaveBeenCalledWith({ where: expect.objectContaining({ productId: { in: ['good', 'bad'] } }) });
  });

  it('allows explicit valid OBJECT replacement instead of rejecting the old association in owned', async () => {
    const { controller, prisma } = setup(malformed());
    const result = await controller.update('vendor', 'campaign', input(), user, req);
    expect(result.products.map(p => p.id)).toEqual(['good']); expect(prisma.campaignProduct.deleteMany).toHaveBeenCalledOnce();
    expect(prisma.campaign.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ products: { create: [{ productId: 'good' }] } }) }));
  });

  it('allows STORE_PROMO repair/creation to clear/ignore supplied products without kind-scoping campaign ownership', async () => {
    const { controller, prisma } = setup(malformed());
    const repaired = await controller.update('vendor', 'campaign', input(['bad'], 'STORE_PROMO'), user, req);
    expect(repaired.products).toEqual([]); expect(repaired.visibility).toBe(100); expect(prisma.product.count).not.toHaveBeenCalled();
    const created = await controller.create('vendor', input(['bad'], 'STORE_PROMO'));
    expect(created.products).toEqual([]); expect(prisma.product.count).not.toHaveBeenCalled();
  });

  it('allows cancel/delete cleanup of retained unsupported members under existing state rules', async () => {
    const running = setup({ ...malformed(), status: 'SCHEDULED' });
    expect((await running.controller.cancel('vendor', 'campaign', user, req)).status).toBe('CANCELLED');
    const cancelled = setup({ ...malformed(), status: 'CANCELLED' });
    await cancelled.controller.remove('vendor', 'campaign', user, req);
    expect(cancelled.prisma.campaign.delete).toHaveBeenCalledWith({ where: { id: 'campaign' } });
    expect(cancelled.prisma.campaignProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('runs real tenant ownership/audit before any unsupported retained-member check', async () => {
    const { controller, prisma } = setup({ ...malformed(), vendorId: 'foreign' });
    await expect(controller.publish('vendor', 'campaign', user, req)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(prisma.tenantAccessLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ resourceType: 'Campaign', actorVendorId: 'vendor', ownerVendorId: 'foreign' }) });
    noWrites(prisma);
  });
});
