import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateBuildingDto, CreateBuildingUnitDto, ReorderBuildingLevelsDto, UpdateBuildingDto, UpdateBuildingUnitDto } from './building.dto';

const UUID = '0198f1a2-0000-7000-8000-000000000001';
const UUID2 = '0198f1a2-0000-7000-8000-000000000002';
const errors = async (cls: new () => object, body: unknown) =>
  (await validate(plainToInstance(cls, body) as object, { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

describe('building DTOs', () => {
  it('create: needs a name, takes optional levels with finite elevations within ±500, refuses more than 40', async () => {
    expect(await errors(CreateBuildingDto, { name: 'Blok', levels: [{ name: 'Zemin', kind: 'GROUND', elevation: 0 }] })).toEqual([]);
    expect(await errors(CreateBuildingDto, {})).toContain('name');
    expect(await errors(CreateBuildingDto, { name: 'x', kind: 'CASTLE' })).toContain('kind');
    expect(await errors(CreateBuildingDto, { name: 'x', levels: [{ name: 'a', elevation: 501 }] })).toContain('levels');
    expect(await errors(CreateBuildingDto, { name: 'x', levels: Array.from({ length: 41 }, () => ({ name: 'a', elevation: 0 })) })).toContain('levels');
    expect(await errors(CreateBuildingDto, { name: 'x', blockName: null })).toContain('blockName');
  });
  it('building PATCH: baseUpdatedAt required, blockName and northAngle nullable, name not nullable', async () => {
    expect(await errors(UpdateBuildingDto, { name: 'x' })).toContain('baseUpdatedAt');
    expect(await errors(UpdateBuildingDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', blockName: null, northAngle: null })).toEqual([]);
    expect(await errors(UpdateBuildingDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', name: null })).toContain('name');
  });
  it('unit add: homeId is a uuid; placement is the whole triple; mappings are uuid pairs', async () => {
    expect(await errors(CreateBuildingUnitDto, { homeId: 'x' })).toContain('homeId');
    expect(await errors(CreateBuildingUnitDto, { homeId: UUID, kind: 'SHOP', unitNo: '3', placement: { bx: 1, bz: 2, bRotationY: 0 }, mappings: [{ homeLevelId: UUID, buildingLevelId: UUID2 }] })).toEqual([]);
    expect(await errors(CreateBuildingUnitDto, { homeId: UUID, placement: { bx: 1, bz: 2 } })).toContain('placement');
    expect(await errors(CreateBuildingUnitDto, { homeId: UUID, mappings: [{ homeLevelId: 'x', buildingLevelId: UUID2 }] })).toContain('mappings');
    expect(await errors(CreateBuildingUnitDto, { homeId: UUID, unitNo: '' })).toContain('unitNo');
  });
  it('unit PATCH: baseUpdatedAt required; null clears unitNo, bbNo, deedGrossArea and placement; by and kind are not nullable', async () => {
    expect(await errors(UpdateBuildingUnitDto, { kind: 'FLAT' })).toContain('baseUpdatedAt');
    expect(await errors(UpdateBuildingUnitDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', unitNo: null, bbNo: null, deedGrossArea: null, placement: null })).toEqual([]);
    expect(await errors(UpdateBuildingUnitDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', by: null })).toContain('by');
    expect(await errors(UpdateBuildingUnitDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', kind: null })).toContain('kind');
    expect(await errors(UpdateBuildingUnitDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', deedGrossArea: -1 })).toContain('deedGrossArea');
    expect(await errors(UpdateBuildingUnitDto, { baseUpdatedAt: '2026-11-14T10:00:00.000Z', placement: { bx: Number.NaN, bz: 0, bRotationY: 0 } })).toContain('placement');
  });
  it('level order: uuids, 1 to 40', async () => {
    expect(await errors(ReorderBuildingLevelsDto, { levelIds: [UUID, UUID2] })).toEqual([]);
    expect(await errors(ReorderBuildingLevelsDto, { levelIds: [] })).toContain('levelIds');
    expect(await errors(ReorderBuildingLevelsDto, { levelIds: ['nope'] })).toContain('levelIds');
  });
});
