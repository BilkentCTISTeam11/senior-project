import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { ImportStatus } from '../generated/prisma/client';
import { type ImportField, type ImportMapping, VendorImportsService } from './vendor-imports.service';

const headers = ['name', 'sku', 'price', 'stock', 'category', 'widthCm', 'depthCm', 'heightCm', 'minStock', 'leadTimeDays'] as const;
const mapping: ImportMapping = Object.fromEntries(headers.map(field => [field, field]));
const newProduct = (sku = 'NEW') => ({ name: 'New chair', sku, price: '100', stock: '5', category: 'Leaf', widthCm: '100', depthCm: '50', heightCm: '50' });
interface Product { id: string; sku: string; kind: unknown; price: number }
interface Variant { id: string; sku: string; stock: number; productId: string; product: { kind?: unknown } }
function setup(rows: Partial<Record<ImportField, string>>[], products: Product[] = [], variants: Variant[] = []) {
  const csv = [headers.join(';'), ...rows.map(row => headers.map(field => row[field] ?? '').join(';'))].join('\n');
  const state = { id: 'import', status: ImportStatus.UPLOADED as ImportStatus, headers: [...headers], rawCsv: csv,
    mapping: null as ImportMapping | null, report: [] as unknown, okRows: 0, warningRows: 0, errorRows: 0 };
  const repository = { products, variants };
  const prisma = {
    vendorImport: {
      findUniqueOrThrow: vi.fn(async () => ({ ...state })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data)),
      updateMany: vi.fn(async ({ where, data }: { where: { status: ImportStatus }; data: { status: ImportStatus } }) => {
        if (state.status !== where.status) return { count: 0 };
        Object.assign(state, data); return { count: 1 };
      }),
    },
    // Honor any supplied kind filters: an accidental OBJECT-only lookup must fail these
    // full-valid-row regressions by incorrectly turning a known unsupported SKU into CREATE.
    product: { findMany: vi.fn(async ({ where }: { where: { kind?: unknown } }) =>
      repository.products.filter(p => where.kind === undefined || p.kind === where.kind)), findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}), update: vi.fn().mockResolvedValue({}) },
    productVariant: { findMany: vi.fn(async ({ where }: { where: { product?: { kind?: unknown } } }) =>
      repository.variants.filter(v => where.product?.kind === undefined || v.product.kind === where.product.kind)), update: vi.fn().mockResolvedValue({}) },
    // CV2-17 (L1): one statement answers "is this slug a live or a former product slug?".
    $queryRaw: vi.fn(async (_sql: { values: unknown[] }) => [{ taken: false }]),
    category: { findMany: vi.fn().mockResolvedValue([{ id: 'leaf', name: 'Leaf', slug: 'leaf' }]) },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { prisma, state, repository, service: new VendorImportsService(prisma as unknown as PrismaService) };
}
const matchedProduct = (kind: unknown = 'OBJECT', sku = 'PROD'): Product => ({ id: `product-${sku}`, sku, kind, price: 100 });
const matchedVariant = (kind: unknown = 'OBJECT', sku = 'VAR'): Variant => ({ id: `variant-${sku}`, sku, stock: 0, productId: 'parent', product: { kind } });
function noTargetWrites(prisma: ReturnType<typeof setup>['prisma']) {
  expect(prisma.product.create).not.toHaveBeenCalled(); expect(prisma.product.update).not.toHaveBeenCalled();
  expect(prisma.productVariant.update).not.toHaveBeenCalled(); expect(prisma.$transaction).not.toHaveBeenCalled();
}

describe('CSV authoritative all-kind matching and real rebuilt apply path', () => {
  it.each([
    ['product SURFACE', [matchedProduct('SURFACE')], [], 'prod'],
    ['product missing kind', [{ ...matchedProduct(), kind: undefined }], [], 'prod'],
    ['variant SURFACE', [], [matchedVariant('SURFACE')], 'var'],
    ['variant missing parent kind', [], [{ ...matchedVariant(), product: {} }], 'var'],
  ] as const)('rejects %s, never creates/updates its target, and restores IMPORT_NOTHING retry state', async (_reason, products, variants, sku) => {
    const { service, prisma, state } = setup([newProduct(sku)], [...products], [...variants]);
    const validated = await service.validate('vendor', { id: 'import' }, mapping);
    expect(validated.counts).toEqual({ total: 1, ok: 0, warning: 0, error: 1 });
    expect(validated.preview[0]).toMatchObject({ level: 'ERROR', action: null, issues: [{ code: 'E_PRODUCT_KIND_UNSUPPORTED', field: 'sku' }] });
    expect(validated.creates).toBe(0); expect(validated.updates).toBe(0);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(service.commit('vendor', { id: 'import' })).rejects.toMatchObject({ response: { code: 'IMPORT_NOTHING' } });
      expect(state.status).toBe('VALIDATED');
    }
    noTargetWrites(prisma);
    expect(prisma.vendorImport.updateMany.mock.calls.map(([call]) => call.data.status)).toEqual(['IMPORTING', 'VALIDATED', 'IMPORTING', 'VALIDATED']);
  });

  it('applies only the valid product/variant/create rows and retains unsupported report/count bookkeeping', async () => {
    const { service, prisma, state } = setup([
      { sku: 'BAD-P', stock: '5' }, { sku: 'BAD-V', stock: '5' },
      { sku: 'GOOD-P', stock: '8' }, { sku: 'GOOD-V', stock: '7' }, newProduct(),
    ], [matchedProduct('SURFACE', 'BAD-P'), matchedProduct('OBJECT', 'GOOD-P')], [matchedVariant('SURFACE', 'BAD-V'), matchedVariant('OBJECT', 'GOOD-V')]);
    const validation = await service.validate('vendor', { id: 'import' }, mapping);
    expect(validation.counts).toEqual({ total: 5, ok: 3, warning: 0, error: 2 });
    noTargetWrites(prisma);
    const committed = await service.commit('vendor', { id: 'import' });
    expect(committed).toEqual({ id: 'import', counts: { total: 5, ok: 3, warning: 0, error: 2 }, applied: 3 });
    expect(prisma.product.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'product-GOOD-P' }, data: { stock: 8 } });
    expect(prisma.productVariant.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'variant-GOOD-V' }, data: { stock: 7, available: true } });
    expect(prisma.product.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ vendorId: 'vendor', sku: 'NEW', status: 'DRAFT', width: 1, depth: 0.5, height: 0.5 }) });
    expect(state).toMatchObject({ status: 'COMPLETED', rawCsv: '', okRows: 3, warningRows: 0, errorRows: 2 });
    expect(state.report).toEqual(['BAD-P', 'BAD-V'].map(sku => expect.objectContaining({ sku, level: 'ERROR', action: null, issues: [{ code: 'E_PRODUCT_KIND_UNSUPPORTED', field: 'sku' }] })));
    expect(prisma.product.findMany).toHaveBeenCalledTimes(2); expect(prisma.productVariant.findMany).toHaveBeenCalledTimes(2);
    await expect(service.commit('vendor', { id: 'import' })).rejects.toMatchObject({ response: { code: 'IMPORT_DONE' } });
  });

  it('rebuilds matching at commit instead of trusting the validated CREATE decision', async () => {
    const { service, prisma, repository, state } = setup([newProduct('RESOLVED'), { sku: 'GOOD', stock: '6' }], [matchedProduct('OBJECT', 'GOOD')]);
    const validation = await service.validate('vendor', { id: 'import' }, mapping);
    expect(validation.creates).toBe(1); expect(validation.counts.error).toBe(0);
    // A different controlled authoritative snapshot, not proof of an actual persisted kind transition.
    repository.products = [...repository.products, matchedProduct('SURFACE', 'RESOLVED')];
    expect(await service.commit('vendor', { id: 'import' })).toMatchObject({ applied: 1, counts: { error: 1, ok: 1 } });
    expect(prisma.product.create).not.toHaveBeenCalled();
    expect(prisma.product.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'product-GOOD' }, data: { stock: 6 } });
    expect(state.report).toEqual([expect.objectContaining({ sku: 'RESOLVED', action: null, level: 'ERROR' })]);
  });

  it('keeps product-match precedence over a same-code unsupported variant', async () => {
    const { service, prisma } = setup([{ sku: 'same', stock: '9' }], [matchedProduct('OBJECT', 'SAME')], [matchedVariant('SURFACE', 'SAME')]);
    expect((await service.validate('vendor', { id: 'import' }, mapping)).preview[0]?.action).toBe('UPDATE_PRODUCT');
    await service.commit('vendor', { id: 'import' });
    expect(prisma.product.update).toHaveBeenCalledOnce(); expect(prisma.productVariant.update).not.toHaveBeenCalled();
  });

  it('does not fall back to an OBJECT variant when the matching product is unsupported', async () => {
    const { service, prisma } = setup([{ sku: 'SAME', stock: '9' }], [matchedProduct('SURFACE', 'SAME')], [matchedVariant('OBJECT', 'SAME')]);
    expect((await service.validate('vendor', { id: 'import' }, mapping)).preview[0]?.level).toBe('ERROR');
    await expect(service.commit('vendor', { id: 'import' })).rejects.toMatchObject({ response: { code: 'IMPORT_NOTHING' } });
    noTargetWrites(prisma);
  });

  it('retains case-insensitive in-file duplicate rejection for unsupported matches', async () => {
    const { service } = setup([{ sku: 'PROD', stock: '1' }, { sku: 'prod', stock: '2' }], [matchedProduct('SURFACE')]);
    const result = await service.validate('vendor', { id: 'import' }, mapping);
    expect(result.preview[0]?.issues[0]?.code).toBe('E_PRODUCT_KIND_UNSUPPORTED');
    expect(result.preview[1]?.issues[0]?.code).toBe('E_SKU_DUPLICATE');
  });

  it('keeps global slug collision detection all-kind for an otherwise valid new OBJECT', async () => {
    const { service, prisma } = setup([newProduct()]);
    prisma.$queryRaw.mockResolvedValueOnce([{ taken: true }]).mockResolvedValueOnce([{ taken: false }]); // a SURFACE product holds `new-chair`
    await service.validate('vendor', { id: 'import' }, mapping); await service.commit('vendor', { id: 'import' });
    expect(prisma.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ slug: 'new-chair-2', sku: 'NEW' }) });
    expect(prisma.$queryRaw.mock.calls[0]![0].values).toEqual(['new-chair', 'new-chair']);
  });

  it('CV2-17: never re-mints a former slug held in product_slug_redirects', async () => {
    const { service, prisma } = setup([newProduct()]);
    prisma.$queryRaw.mockResolvedValueOnce([{ taken: true }]).mockResolvedValue([{ taken: false }]); // `new-chair` is a former slug
    await service.validate('vendor', { id: 'import' }, mapping); await service.commit('vendor', { id: 'import' });
    expect((prisma.$queryRaw.mock.calls[0]![0] as unknown as { text: string }).text).toMatch(/product_slug_redirects/);
    expect(prisma.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ slug: 'new-chair-2', sku: 'NEW' }) });
  });
});
