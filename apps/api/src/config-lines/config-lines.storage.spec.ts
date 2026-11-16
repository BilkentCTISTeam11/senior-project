import { ConfigModuleTypeSchema, STORAGE_MODULE_TYPES, configPayloadVersionFor, type ConfigModuleType } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { ConfigLinesService } from './config-lines.service';

/** CV3-09a review R2/R9: the admin write path refuses storage types until 09f, and writes the payload version of the module type. */
const payload = {
  params: { width: { min: 0.4, max: 1.2 }, height: { min: 2, max: 2.6 }, depth: { min: 0.4, max: 0.65 } },
  options: {},
  finishKinds: ['frontFinish'],
};
const dto = (moduleType: ConfigModuleType) => ({ name: 'Gardirop', moduleType, width: 0.9, height: 2.4, depth: 0.6, payload });
const make = () => {
  const prisma = {
    configLine: { findUnique: vi.fn(async () => ({ id: 'line', ownerVendorId: 'v', ownerKind: 'PLATFORM' })) },
    category: { findUnique: vi.fn(async () => null) },
  };
  return { service: new ConfigLinesService(prisma as never, {} as never, {} as never), prisma };
};
const admin = { id: 'admin' } as never;

describe('admin template create with a storage module type', () => {
  it.each(STORAGE_MODULE_TYPES)('%s is 400 CONFIG_MODULE_TYPE_UNAVAILABLE before any category or payload work', async (type) => {
    const { service, prisma } = make();
    await expect(service.createTemplate('line', dto(type) as never, admin)).rejects.toMatchObject({
      status: 400,
      response: { code: 'CONFIG_MODULE_TYPE_UNAVAILABLE', details: { moduleType: type } },
    });
    expect(prisma.category.findUnique).not.toHaveBeenCalled();
  });

  it('a kitchen type is not refused by that rule (it reaches the category lookup)', async () => {
    const { service, prisma } = make();
    await expect(service.createTemplate('line', dto('BASE') as never, admin)).rejects.toMatchObject({ response: { code: 'CONFIG_CATEGORY_MISSING' } });
    expect(prisma.category.findUnique).toHaveBeenCalled();
  });
});

describe('payload version of a module type', () => {
  it('kitchen types write version 1, the three storage carcass types version 2', () => {
    const versions = Object.fromEntries(ConfigModuleTypeSchema.options.map((t) => [t, configPayloadVersionFor(t)]));
    expect(Object.values(versions).filter((v) => v === 2)).toHaveLength(3);
    expect(versions).toMatchObject({ BASE: 1, END_PANEL: 1, STORAGE: 2, STORAGE_SLIDING: 2, STORAGE_CORNER: 2, STORAGE_FILLER: 1, STORAGE_END_PANEL: 1 });
  });
});
