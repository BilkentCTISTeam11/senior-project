import { ConfigModuleTypeSchema, STORAGE_MODULE_TYPES, configPayloadVersionFor, type ConfigModuleType } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { ConfigLinesService } from './config-lines.service';

/** CV3-09f: the admin write path authors storage types on a STORAGE line (09a's refusal is lifted) and writes the payload version of the module type. */
const payload = {
  params: { width: { min: 0.4, max: 1.2 }, height: { min: 2, max: 2.6 }, depth: { min: 0.4, max: 0.65 } },
  options: {},
  finishKinds: ['frontFinish'],
};
const dto = (moduleType: ConfigModuleType) => ({ name: 'Gardirop', moduleType, width: 0.9, height: 2.4, depth: 0.6, payload });
const make = (kind: 'KITCHEN' | 'STORAGE', flags: { storage?: boolean } = {}) => {
  const prisma = {
    configLine: { findUnique: vi.fn(async () => ({ id: 'line', ownerVendorId: 'v', ownerKind: 'PLATFORM', kind })) },
    category: { findUnique: vi.fn(async () => null) },
  };
  const config = { get: vi.fn((key: string) => (key === 'CUSTOM_FURNITURE_ENABLED' ? true : key === 'CUSTOM_STORAGE_ENABLED' ? Boolean(flags.storage) : undefined)) };
  return { service: new ConfigLinesService(prisma as never, {} as never, config as never), prisma };
};
const admin = { id: 'admin' } as never;

describe('admin template create: module type against line kind', () => {
  it.each(STORAGE_MODULE_TYPES)('%s on a KITCHEN line is 400 CONFIG_MODULE_TYPE_LINE_MISMATCH before any category lookup', async (type) => {
    const { service, prisma } = make('KITCHEN', { storage: true });
    await expect(service.createTemplate('line', dto(type) as never, admin)).rejects.toMatchObject({
      status: 400,
      response: { code: 'CONFIG_MODULE_TYPE_LINE_MISMATCH', details: { moduleType: type, lineKind: 'KITCHEN' } },
    });
    expect(prisma.category.findUnique).not.toHaveBeenCalled();
  });

  it('a kitchen type on a STORAGE line is refused the same way', async () => {
    const { service } = make('STORAGE', { storage: true });
    await expect(service.createTemplate('line', dto('BASE') as never, admin)).rejects.toMatchObject({ response: { code: 'CONFIG_MODULE_TYPE_LINE_MISMATCH' } });
  });

  it.each(STORAGE_MODULE_TYPES)('%s on a STORAGE line reaches the dolap-modulu lookup (flag on)', async (type) => {
    const { service, prisma } = make('STORAGE', { storage: true });
    await expect(service.createTemplate('line', dto(type) as never, admin)).rejects.toMatchObject({ response: { code: 'CONFIG_CATEGORY_MISSING', message: expect.stringContaining('dolap-modulu') } });
    expect(prisma.category.findUnique).toHaveBeenCalledWith({ where: { slug: 'dolap-modulu' }, select: { id: true } });
  });

  it('a kitchen type on a KITCHEN line still files under mutfak-modulu', async () => {
    const { service, prisma } = make('KITCHEN');
    await expect(service.createTemplate('line', dto('BASE') as never, admin)).rejects.toMatchObject({ response: { code: 'CONFIG_CATEGORY_MISSING' } });
    expect(prisma.category.findUnique).toHaveBeenCalledWith({ where: { slug: 'mutfak-modulu' }, select: { id: true } });
  });

  it('storage flag off: an HTTP create is 409 FEATURE_DISABLED, the seed (seedKey) is not refused', async () => {
    const { service, prisma } = make('STORAGE', { storage: false });
    await expect(service.createTemplate('line', dto('STORAGE') as never, admin)).rejects.toMatchObject({ status: 409, response: { code: 'FEATURE_DISABLED' } });
    expect(prisma.category.findUnique).not.toHaveBeenCalled();
    await expect(service.createTemplate('line', dto('STORAGE') as never, admin, { seedKey: 'gardirop-kapakli' })).rejects.toMatchObject({ response: { code: 'CONFIG_CATEGORY_MISSING' } });
  });
});

describe('payload version of a module type', () => {
  it('kitchen types write version 1, the three storage carcass types version 2', () => {
    const versions = Object.fromEntries(ConfigModuleTypeSchema.options.map((t) => [t, configPayloadVersionFor(t)]));
    expect(Object.values(versions).filter((v) => v === 2)).toHaveLength(3);
    expect(versions).toMatchObject({ BASE: 1, END_PANEL: 1, STORAGE: 2, STORAGE_SLIDING: 2, STORAGE_CORNER: 2, STORAGE_FILLER: 1, STORAGE_END_PANEL: 1 });
  });
});
