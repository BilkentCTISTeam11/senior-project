import { BadRequestException, ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { FAMILY_PICKER_AXES } from '../catalog/product-families';
import { UpdateFamilyMemberDto } from './admin-product-family.dto';
import { AdminProductFamilyService, cleanFamilyLabel, mapFamilyMemberDbError, sameFamilyLabel } from './admin-product-family.service';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: UpdateFamilyMemberDto });
const fails = async (body: unknown) => {
  try {
    await validate(body);
  } catch (error) {
    return error as BadRequestException;
  }
  throw new Error('expected a validation failure');
};

describe('UpdateFamilyMemberDto (the request pipe)', () => {
  it('accepts every field with its exact type, and null to clear the colour', async () => {
    await expect(validate({ label: 'Gri', axis: 'COLOUR_SIZE', colourHex: '#112233', sortOrder: 3, isDefault: true })).resolves.toMatchObject({ label: 'Gri', sortOrder: 3, isDefault: true });
    await expect(validate({ colourHex: null })).resolves.toMatchObject({ colourHex: null });
    for (const axis of FAMILY_PICKER_AXES) await expect(validate({ axis })).resolves.toMatchObject({ axis });
  });

  it.each([
    [{ axis: 'MOUNT' }],
    [{ axis: 'WEIGHT' }],
    [{ axis: null }],
    [{ label: 5 }],
    [{ label: null }],
    [{ label: ['a'] }],
    [{ sortOrder: '3' }],
    [{ sortOrder: 1.5 }],
    [{ sortOrder: -1 }],
    [{ sortOrder: 1001 }],
    [{ sortOrder: null }],
    [{ isDefault: 'false' }],
    [{ isDefault: 'true' }],
    [{ isDefault: null }],
    [{ colourHex: 5 }],
    [{ name: 'Rename' }],
    [{ productId: 'x' }],
  ])('refuses %j with a 400 (no implicit conversion, no unknown field)', async (body) => {
    const error = await fails(body);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
  });
});

describe('sameFamilyLabel (Turkish and default case folds)', () => {
  it.each([
    ['Koyu Gri', 'koyu gri'],
    ['KOYU GRİ', 'Koyu Gri'],
    ['KOYU GRI', 'Koyu Gri'],
    ['KOYU GRI', 'koyu gri'],
    ['SILVER', 'Silver'],
    ['Işık', 'ışık'],
  ])('%s equals %s', (a, b) => {
    expect(sameFamilyLabel(a, b)).toBe(true);
    expect(sameFamilyLabel(b, a)).toBe(true);
  });
  it('keeps different labels apart', () => {
    expect(sameFamilyLabel('Gri', 'Bej')).toBe(false);
    expect(sameFamilyLabel('Gri', 'Gri 2')).toBe(false);
  });
});

describe('cleanFamilyLabel', () => {
  it('removes surrounding spaces only and normalises to NFC', () => {
    expect(cleanFamilyLabel('  Koyu Gri  ')).toBe('Koyu Gri');
    expect(cleanFamilyLabel('Café')).toBe('Café');
    expect(cleanFamilyLabel('a  b')).toBe('a  b');
    expect(cleanFamilyLabel(' a')).toBe(' a'); // a no-break space is not trimmed: the label rule then refuses it
  });
});

describe('mapFamilyMemberDbError', () => {
  const asPg = (constraint: string) => Object.assign(new Error('boom'), { code: '23514', constraint });
  const asAdapter = (message: string) => Object.assign(new Error('Invalid prisma.productFamilyMember.update() invocation'), { cause: { originalCode: '23514', originalMessage: message } });
  const code = (e: unknown) => ((e as BadRequestException).getResponse() as { code: string }).code;

  it.each([
    ['product_family_members_label_valid', 400, 'FAMILY_LABEL_INVALID'],
    ['product_family_members_colour_hex_valid', 400, 'FAMILY_COLOUR_INVALID'],
    ['product_family_members_colour_axis', 400, 'FAMILY_COLOUR_AXIS'],
    ['product_family_members_one_default', 409, 'FAMILY_DEFAULT_CONFLICT'],
    ['product_family_members_family_id_label_key', 409, 'FAMILY_LABEL_TAKEN'],
  ])('maps %s (native error and adapter message) to %s %s', (constraint, status, expected) => {
    for (const error of [asPg(constraint), asAdapter(`new row violates check constraint "${constraint}"`)]) {
      const mapped = mapFamilyMemberDbError(error);
      expect((mapped as BadRequestException).getStatus()).toBe(status);
      expect(code(mapped)).toBe(expected);
      expect(JSON.stringify((mapped as BadRequestException).getResponse())).not.toContain('product_family_members');
    }
  });

  it('returns anything else unchanged, and the service errors it throws itself pass through', () => {
    const other = new Error('connection reset');
    expect(mapFamilyMemberDbError(other)).toBe(other);
    const http = new ConflictException({ code: 'FAMILY_LABEL_TAKEN', message: 'x' });
    expect(mapFamilyMemberDbError(http)).toBe(http);
  });
});

/** A fake transaction client over one family; records the order of writes. */
function fake(initial: { productId: string; label: string; axis?: string; colourHex?: string | null; isDefault?: boolean; sortOrder?: number; deleted?: boolean; status?: string; takenDown?: boolean }[]) {
  const log: string[] = [];
  const rows = initial.map((r) => ({ axis: 'COLOUR', colourHex: null as string | null, isDefault: false, sortOrder: 0, deleted: false, status: 'ACTIVE', takenDown: false, ...r }));
  const recordOf = (r: (typeof rows)[number]) => ({
    familyId: 'fam',
    productId: r.productId,
    label: r.label,
    axis: r.axis,
    colourHex: r.colourHex,
    isDefault: r.isDefault,
    sortOrder: r.sortOrder,
    product: { slug: `s-${r.productId}`, name: `Koltuk, ${r.label}`, status: r.status, deletedAt: r.deleted ? new Date() : null, takenDownAt: r.takenDown ? new Date() : null, images: [], vendorId: 'v1' },
  });
  const tx = {
    $queryRaw: vi.fn(async () => {
      log.push('lock');
      return [];
    }),
    productFamilyMember: {
      findUnique: vi.fn(async ({ where }: { where: { productId: string } }) => {
        const r = rows.find((x) => x.productId === where.productId);
        return r ? recordOf(r) : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { familyId: string; productId?: { not: string } } }) =>
        rows.filter((r) => where.productId?.not === undefined || r.productId !== where.productId.not).map(recordOf),
      ),
      findFirst: vi.fn(async () => {
        const r = rows.find((x) => x.isDefault);
        return r ? { productId: r.productId } : null;
      }),
      update: vi.fn(async ({ where, data }: { where: { productId: string }; data: Record<string, unknown> }) => {
        log.push(`update ${where.productId} ${JSON.stringify(data)}`);
        Object.assign(rows.find((x) => x.productId === where.productId)!, data);
      }),
    },
  };
  (tx as Record<string, unknown>).product = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (rows.some((x) => x.productId === where.id) ? { name: `Koltuk, ${rows.find((x) => x.productId === where.id)!.label}`, vendorId: 'v1' } : null)),
  };
  const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
  const audit = { record: vi.fn(async (entry: unknown, db: unknown) => void log.push(`audit ${db === tx ? 'in-tx' : 'OUTSIDE'} ${(entry as { action: string }).action}`)) };
  const service = new AdminProductFamilyService(prisma as never, audit as never);
  return { service, log, rows, audit, tx };
}

describe('AdminProductFamilyService.updateMember', () => {
  const base = () => [
    { productId: 'a', label: 'Gri', isDefault: true, colourHex: '#8e8e8e', sortOrder: 0 },
    { productId: 'b', label: 'Bej', colourHex: '#d8c8a8', sortOrder: 1 },
    { productId: 'c', label: 'Deri', axis: 'MATERIAL', sortOrder: 2, status: 'INACTIVE' },
    { productId: 'gone', label: 'Silinmiş', deleted: true, sortOrder: 3 },
    { productId: 'td', label: 'Kaldırıldı', takenDown: true, sortOrder: 4 },
  ];
  const dto = (o: Record<string, unknown>) => o as UpdateFamilyMemberDto;
  const reason = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (error) {
      const r = (error as BadRequestException).getResponse() as { code: string };
      return { status: (error as BadRequestException).getStatus(), code: r.code };
    }
    return null;
  };

  it('locks the family, writes, then audits in the same transaction', async () => {
    const { service, log } = fake(base());
    await service.updateMember('b', dto({ label: 'Açık Bej' }), 'admin');
    expect(log).toEqual(['lock', 'update b {"label":"Açık Bej"}', 'audit in-tx product.family_member_update']);
  });

  it('switches the default by clearing the old one first (the partial unique index is not deferrable)', async () => {
    const { service, log, audit } = fake(base());
    await service.updateMember('b', dto({ isDefault: true }), 'admin');
    expect(log.filter((l) => l.startsWith('update'))).toEqual(['update a {"isDefault":false}', 'update b {"isDefault":true}']);
    expect(audit.record.mock.calls[0]![0]).toMatchObject({ metadata: { familyId: 'fam', vendorId: 'v1', previousDefaultProductId: 'a', changes: { isDefault: { from: false, to: true } } } });
    // the cleared default has its own row, in the same transaction
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls[1]![0]).toMatchObject({
      action: 'product.family_member_update',
      targetId: 'a',
      targetLabel: 'Koltuk, Gri',
      metadata: { familyId: 'fam', vendorId: 'v1', changes: { isDefault: { from: true, to: false } }, newDefaultProductId: 'b' },
    });
  });

  it('writes nothing and no audit row when nothing changes (also for the same label in other spacing)', async () => {
    const { service, log } = fake(base());
    await service.updateMember('b', dto({ label: ' Bej ', sortOrder: 1, isDefault: false }), 'admin');
    expect(log).toEqual(['lock']);
  });

  it.each([
    ['an empty body', 'a', {}, 400, 'FAMILY_UPDATE_EMPTY'],
    ['an empty label', 'a', { label: '  ' }, 400, 'FAMILY_LABEL_INVALID'],
    ['a forbidden character', 'a', { label: 'A​B' }, 400, 'FAMILY_LABEL_INVALID'],
    ['a bad colour', 'a', { colourHex: 'red' }, 400, 'FAMILY_COLOUR_INVALID'],
    ['a colour on a colourless axis', 'c', { colourHex: '#112233' }, 400, 'FAMILY_COLOUR_AXIS'],
    ['an axis change that strands the colour', 'a', { axis: 'SIZE' }, 400, 'FAMILY_COLOUR_AXIS'],
    ['unsetting the default', 'a', { isDefault: false }, 400, 'FAMILY_DEFAULT_REQUIRED'],
    ['a MOUNT axis that got past the pipe', 'a', { axis: 'MOUNT' }, 400, 'FAMILY_AXIS_INVALID'],
    ['a duplicate label (case-insensitive, Turkish)', 'b', { label: 'GRİ' }, 409, 'FAMILY_LABEL_TAKEN'],
    ['a duplicate label with a plain I', 'b', { label: 'GRI' }, 409, 'FAMILY_LABEL_TAKEN'],
    ['a default that customers cannot see (inactive)', 'c', { isDefault: true }, 400, 'FAMILY_DEFAULT_NOT_VISIBLE'],
    ['a default that is taken down', 'td', { isDefault: true }, 400, 'FAMILY_DEFAULT_NOT_VISIBLE'],
    ['a deleted member', 'gone', { label: 'X' }, 404, 'FAMILY_MEMBER_NOT_FOUND'],
    ['a non-member', 'zzz', { label: 'X' }, 404, 'FAMILY_MEMBER_NOT_FOUND'],
  ])('refuses %s with %s %s and writes nothing', async (_name, id, body, status, code) => {
    const { service, log, audit } = fake(base());
    expect(await reason(service.updateMember(id, dto(body), 'admin'))).toEqual({ status, code });
    expect(log.filter((l) => l.startsWith('update') || l.startsWith('audit'))).toEqual([]);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('records exactly the changed fields with before and after, and that the name is unchanged', async () => {
    const { service, audit } = fake(base());
    await service.updateMember('b', dto({ label: 'Açık Bej', colourHex: '#D8C8A9', sortOrder: 5 }), 'admin-1');
    expect(audit.record.mock.calls[0]![0]).toEqual({
      actorId: 'admin-1',
      action: 'product.family_member_update',
      targetType: 'product',
      targetId: 'b',
      targetLabel: 'Koltuk, Bej',
      metadata: {
        familyId: 'fam',
        vendorId: 'v1',
        changes: { label: { from: 'Bej', to: 'Açık Bej' }, colourHex: { from: '#d8c8a8', to: '#d8c8a9' }, sortOrder: { from: 1, to: 5 } },
        nameUnchanged: true,
      },
    });
  });

  it('maps a database refusal inside the transaction (a raced default) to 409 instead of 500', async () => {
    const f = fake(base());
    f.tx.productFamilyMember.update.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23505', constraint: 'product_family_members_one_default' }));
    expect(await reason(f.service.updateMember('b', dto({ isDefault: true }), 'admin'))).toEqual({ status: 409, code: 'FAMILY_DEFAULT_CONFLICT' });
  });

  it('reports NotFound as a NotFoundException', async () => {
    const { service } = fake(base());
    await expect(service.updateMember('zzz', dto({ label: 'X' }), 'a')).rejects.toBeInstanceOf(NotFoundException);
  });
});
