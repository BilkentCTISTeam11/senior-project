import { describe, expect, it, vi } from 'vitest';
import {
  assertLightSpecWritable,
  clearIncompatibleLightSpecOnFixtureTypeChange,
  deleteProductCustomIes,
  lightSpecOfProduct,
  uploadProductCustomIes,
  writeLightSpec,
} from './light-spec';
import { assertExpectedDatabase, seedLightProfiles } from './seed-light-profiles';
import type { ProductLightSpec } from '../generated/prisma/client';

const VALID_IES_BUF = Buffer.from(
  ['IESNA:LM-63-2002', 'TILT=NONE', '1 500 1 3 1 1 2 0 0 0', '1.0 1.0 10', '0 45 90', '0', '100 50 0'].join('\n'),
  'utf8',
);

function makeRow(overrides: Partial<ProductLightSpec> = {}): ProductLightSpec {
  return {
    productId: 'p1',
    lightType: null,
    profileId: null,
    lumens: null,
    cct: null,
    customIesKey: null,
    customIesUrl: null,
    customIesFilename: null,
    customIesSha256: null,
    customIesSourceUrl: null,
    customIesLicenceTerms: null,
    customIesUploadedAt: null,
    ...overrides,
  };
}

describe('S7-02 lightSpecOfProduct', () => {
  it('returns null when fixtureType is NONE or row is absent', () => {
    expect(lightSpecOfProduct(null, 'SPOT')).toBeNull();
    expect(lightSpecOfProduct(makeRow({ profileId: 'spot-24' }), 'NONE')).toBeNull();
  });

  it('drops stale lightType/profileId incompatible with current fixtureType', () => {
    const stale = makeRow({ lightType: 'downlight', profileId: 'spot-24', lumens: 800 });
    expect(lightSpecOfProduct(stale, 'PENDANT', 'avize-sarkit')).toEqual({
      lightType: null,
      profileId: null,
      lumens: 800,
      cct: null,
      customIes: null,
    });
  });

  it('exposes customIes when all fields are present', () => {
    const uploadedAt = new Date('2026-12-08T12:00:00.000Z');
    const row = makeRow({
      customIesKey: 'products/p1/ies/a.ies',
      customIesUrl: 'https://cdn.example/products/p1/ies/a.ies',
      customIesFilename: 'lamp.ies',
      customIesSha256: 'a'.repeat(64),
      customIesSourceUrl: 'https://vendor.example/lamp.ies',
      customIesLicenceTerms: 'Manufacturer redistribution allowed',
      customIesUploadedAt: uploadedAt,
    });
    expect(lightSpecOfProduct(row, 'SPOT')?.customIes).toEqual({
      url: 'https://cdn.example/products/p1/ies/a.ies',
      filename: 'lamp.ies',
      sha256: 'a'.repeat(64),
      sourceUrl: 'https://vendor.example/lamp.ies',
      licenceTerms: 'Manufacturer redistribution allowed',
      uploadedAt: '2026-12-08T12:00:00.000Z',
    });
  });
});

describe('S7-02 assertLightSpecWritable', () => {
  const tx = {
    lightProfile: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'spot-24' || where.id === 'downlight-batwing' ? { id: where.id } : null,
      ),
    },
  };

  it('rejects SURFACE or fixtureType=NONE', async () => {
    await expect(
      assertLightSpecWritable(tx as never, { kind: 'SURFACE', fixtureType: 'SPOT', lightSpec: { profileId: 'spot-24' } }),
    ).rejects.toThrow(/lighting OBJECT/);
    await expect(
      assertLightSpecWritable(tx as never, { kind: 'OBJECT', fixtureType: 'NONE', lightSpec: { profileId: 'spot-24' } }),
    ).rejects.toThrow(/lighting OBJECT/);
  });

  it('rejects disallowed profileId for lightType and invalid lightType for fixtureType', async () => {
    await expect(
      assertLightSpecWritable(tx as never, { kind: 'OBJECT', fixtureType: 'SPOT', lightSpec: { lightType: 'chandelier' } }),
    ).rejects.toThrow(/not valid for fixture type/);
    await expect(
      assertLightSpecWritable(tx as never, { kind: 'OBJECT', fixtureType: 'SPOT', lightSpec: { profileId: 'chandelier' } }),
    ).rejects.toThrow(/not allowed for light type/);
  });

  it('accepts valid subtype + allowed profileId', async () => {
    await expect(
      assertLightSpecWritable(tx as never, {
        kind: 'OBJECT',
        fixtureType: 'SPOT',
        lightSpec: { lightType: 'downlight', profileId: 'downlight-batwing', lumens: 900, cct: 4000 },
      }),
    ).resolves.toBeUndefined();
  });
});

describe('S7-02 writeLightSpec & fixtureType transition cleanup', () => {
  it('clears non-IES fields on null while preserving customIes, and deletes + bumps content_version when no customIes', async () => {
    const deleteFn = vi.fn();
    const updateFn = vi.fn(async () => makeRow({ customIesUrl: 'https://cdn/a.ies' }));
    const execRaw = vi.fn();

    // Case 1: no custom IES -> delete row + manual content_version bump
    const txNoIes = {
      productLightSpec: {
        findUnique: vi.fn(async () => makeRow({ profileId: 'spot-24' })),
        delete: deleteFn,
        update: updateFn,
        upsert: vi.fn(),
      },
      $executeRaw: execRaw,
    };
    await writeLightSpec(txNoIes as never, 'p1', null);
    expect(deleteFn).toHaveBeenCalledWith({ where: { productId: 'p1' } });
    expect(execRaw).toHaveBeenCalledTimes(1);

    // Case 2: has custom IES -> update non-IES fields to null, do NOT delete or manually bump
    deleteFn.mockClear();
    execRaw.mockClear();
    const txWithIes = {
      productLightSpec: {
        findUnique: vi.fn(async () => makeRow({ profileId: 'spot-24', customIesUrl: 'https://cdn/a.ies' })),
        delete: deleteFn,
        update: updateFn,
        upsert: vi.fn(),
      },
      $executeRaw: execRaw,
    };
    await writeLightSpec(txWithIes as never, 'p1', null);
    expect(deleteFn).not.toHaveBeenCalled();
    expect(updateFn).toHaveBeenCalledWith({
      where: { productId: 'p1' },
      data: { lightType: null, profileId: null, lumens: null, cct: null },
    });
    expect(execRaw).not.toHaveBeenCalled();
  });

  it('clears incompatible lightType/profileId when fixtureType changes SPOT -> PENDANT while retaining lumens', async () => {
    const updateFn = vi.fn();
    const tx = {
      productLightSpec: {
        findUnique: vi.fn(async () => makeRow({ lightType: 'downlight', profileId: 'spot-24', lumens: 1000 })),
        update: updateFn,
        delete: vi.fn(),
      },
      $executeRaw: vi.fn(),
    };
    await clearIncompatibleLightSpecOnFixtureTypeChange(tx as never, 'p1', 'PENDANT', 'avize-sarkit');
    expect(updateFn).toHaveBeenCalledWith({
      where: { productId: 'p1' },
      data: { lightType: null, profileId: null },
    });
  });

  it('clears incompatible inherited lightType/profileId on partial PATCH (review B3 scenarios A & B)', async () => {
    const upsertFn = vi.fn(async ({ update }: { update: Record<string, unknown> }) => makeRow(update as Partial<ProductLightSpec>));
    const tx = {
      productLightSpec: {
        findUnique: vi.fn(async () => makeRow({ lightType: 'downlight', profileId: 'downlight-batwing', lumens: 800 })),
        upsert: upsertFn,
        delete: vi.fn(),
        update: vi.fn(),
      },
      $executeRaw: vi.fn(),
    };

    // Scenario A: SPOT -> PENDANT with partial { lumens: 1000 }
    await writeLightSpec(tx as never, 'p1', { lumens: 1000 }, { fixtureType: 'PENDANT', categorySlug: 'avize-sarkit' });
    expect(upsertFn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        update: { lightType: null, profileId: null, lumens: 1000, cct: null },
      }),
    );

    // Scenario B: lightType changes downlight -> spot without profileId -> incompatible downlight-batwing is cleared
    await writeLightSpec(tx as never, 'p1', { lightType: 'spot' }, { fixtureType: 'SPOT', categorySlug: 'spot' });
    expect(upsertFn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        update: { lightType: 'spot', profileId: null, lumens: 800, cct: null },
      }),
    );
  });

  it('resolves downlight profileId when recessShape is CIRCLE (review B2)', () => {
    const row = makeRow({ profileId: 'downlight-lambert' });
    expect(lightSpecOfProduct(row, 'SPOT', 'spot', 'CIRCLE')?.profileId).toBe('downlight-lambert');
    expect(lightSpecOfProduct(row, 'SPOT', 'spot', null)?.profileId).toBeUndefined();
  });
});

describe('S7-02 uploadProductCustomIes & deleteProductCustomIes', () => {
  it('uploads IES, replaces previous S3 key, and deletes S3 key + row cleanly', async () => {
    const put = vi.fn(async (key: string) => `https://cdn.example/${key}`);
    const del = vi.fn(async () => undefined);
    const storage = { newKey: (prefix: string, ext: string) => `${prefix}/new.${ext}`, put, delete: del };

    const upsert = vi.fn(async ({ create }: { create: Record<string, unknown> }) => makeRow(create as Partial<ProductLightSpec>));
    const tx = {
      productLightSpec: { upsert, delete: vi.fn(), update: vi.fn() },
      $executeRaw: vi.fn(),
    };

    const prevKey = 'products/p1/ies/old.ies';
    const uploaded = await uploadProductCustomIes({
      prisma: tx as never,
      storage: storage as never,
      product: {
        id: 'p1',
        kind: 'OBJECT',
        fixtureType: 'SPOT',
        lightSpec: makeRow({ customIesKey: prevKey, customIesUrl: `https://cdn.example/${prevKey}` }),
      },
      file: { buffer: VALID_IES_BUF, originalname: 'fixture.ies' } as Express.Multer.File,
      sourceUrl: 'https://manufacturer.example/fixture.ies',
      licenceTerms: 'Free for commercial visualisation',
    });

    expect(put).toHaveBeenCalledWith('products/p1/ies/new.ies', VALID_IES_BUF, 'text/plain; charset=utf-8');
    expect(del).toHaveBeenCalledWith(prevKey);
    expect(uploaded.customIes?.filename).toBe('fixture.ies');
    // Upsert relies on DB trigger, never manual $executeRaw bump
    expect(tx.$executeRaw).not.toHaveBeenCalled();

    // Now delete custom IES when no other fields are set -> deletes row & bumps content_version once
    del.mockClear();
    await deleteProductCustomIes({
      prisma: tx as never,
      storage: storage as never,
      product: {
        id: 'p1',
        kind: 'OBJECT',
        fixtureType: 'SPOT',
        lightSpec: makeRow({
          customIesKey: 'products/p1/ies/new.ies',
          customIesUrl: 'https://cdn.example/products/p1/ies/new.ies',
        }),
      },
    });
    expect(tx.productLightSpec.delete).toHaveBeenCalledWith({ where: { productId: 'p1' } });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith('products/p1/ies/new.ies');
  });
});

describe('S7-02 seed-light-profiles database safety guard & idempotency', () => {
  it('requires matching --expect-database', () => {
    expect(() => assertExpectedDatabase('postgresql://u:p@localhost:5432/keyif_s7', undefined)).toThrow(/--expect-database/);
    expect(() => assertExpectedDatabase('postgresql://u:p@localhost:5432/keyif_s7', 'keyif')).toThrow(/Database mismatch/);
    expect(() => assertExpectedDatabase('postgresql://u:p@localhost:5432/keyif_s7?schema=public', 'keyif_s7')).not.toThrow();
  });

  it('seedLightProfiles uploads all 24 profiles and replaces all 47 type mappings idempotently', async () => {
    const uploadedKeys: string[] = [];
    const storage = {
      put: vi.fn(async (key: string) => {
        uploadedKeys.push(key);
        return `https://cdn.example/${key}`;
      }),
    };
    const upsert = vi.fn(async () => ({}));
    const deleteMany = vi.fn(async () => ({ count: 47 }));
    const createMany = vi.fn(async () => ({ count: 47 }));
    const prisma = {
      $transaction: async (fn: (tx: unknown) => Promise<void>) =>
        fn({ lightProfile: { upsert }, lightTypeProfile: { deleteMany, createMany } }),
    };

    const r1 = await seedLightProfiles(prisma as never, storage);
    const r2 = await seedLightProfiles(prisma as never, storage);
    expect(r1).toEqual({ profiles: 24, typeMappings: 47 });
    expect(r2).toEqual({ profiles: 24, typeMappings: 47 });
    expect(uploadedKeys).toHaveLength(48);
    expect(upsert).toHaveBeenCalledTimes(48);
    expect(deleteMany).toHaveBeenCalledTimes(2);
    expect(createMany).toHaveBeenCalledTimes(2);
  });
});
