import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateBuildingDto, CreateBuildingUnitDto, ReorderBuildingLevelsDto, UpdateBuildingDto, UpdateBuildingUnitDto, UpdateUnitPlacementsDto } from './building.dto';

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

describe('placements batch DTO (PATCH /buildings/:id/placements)', () => {
  const BASE = '2026-11-14T10:00:00.000Z';
  const item = (over: Record<string, unknown> = {}) => ({ homeId: UUID, baseUpdatedAt: BASE, placement: { bx: 1, bz: 2, bRotationY: 0.5 }, ...over });
  const batch = (units: unknown[]) => ({ units });
  it('takes 1 to 50 items; each has a unit id, the unit’s updatedAt and the whole triple or null', async () => {
    expect(await errors(UpdateUnitPlacementsDto, batch([item(), item({ homeId: UUID2, placement: null })]))).toEqual([]);
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ by: 3 })]))).toEqual([]);
    expect(await errors(UpdateUnitPlacementsDto, batch([]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch(Array.from({ length: 51 }, () => item())))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, {})).toContain('units');
  });
  it('placement is required but nullable: absent is refused, null clears, a half triple or a NaN is refused; by comes with a placement', async () => {
    const { placement: _p, ...without } = item();
    expect(await errors(UpdateUnitPlacementsDto, batch([without]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([{ ...without, placement: undefined }]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ placement: null, by: 3 })]))).toEqual([]);
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ placement: { bx: 1, bz: 2 } })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ placement: { bx: Number.NaN, bz: 0, bRotationY: 0 } })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ by: 501 })]))).toContain('units');
  });
  it('refuses a bad id or date, a null by, and unknown fields (the unit’s other fields are not part of the batch)', async () => {
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ homeId: 'x' })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ baseUpdatedAt: 'nope' })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ baseUpdatedAt: undefined })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ by: null })]))).toContain('units');
    expect(await errors(UpdateUnitPlacementsDto, batch([item({ unitNo: '5' })]))).toContain('units');
  });
});
