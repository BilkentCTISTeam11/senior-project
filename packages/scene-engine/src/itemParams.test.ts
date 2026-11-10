import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { itemParamIssues, validateScene, type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1 + Number(id.replace(/\D/g, '') || 0) * 1.2, y: 0, z: 3 },
  rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('room'), items });
const products = new Map<string, ProductDims>([['p', { productId: 'p', width: 0.6, depth: 0.5, height: 0.7, anchorType: 'FLOOR' }]]);
const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
const host = { kind: 'RAIL', railId: 'r1' } as const;

describe('CV2-16e0a PARAM_EXCLUSIVE', () => {
  it('flags params with config', () => {
    const issues = itemParamIssues(scene([item('i1', { params: { width: 1 }, config })]));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'PARAM_EXCLUSIVE', severity: 'BLOCK', itemIds: ['i1'], details: { clashes: 'params+config' } });
  });

  it.each([
    ['runId', { runId: 'r' }],
    ['slot', { slot: { hostItemId: 'h', key: 'k' } }],
    ['compositionId', { compositionId: 'c' }],
    ['parentItemId', { parentItemId: 'h' }],
  ] as const)('flags host with %s', (key, extra) => {
    const issues = itemParamIssues(scene([item('i1', { host, ...extra })]));
    expect(issues.map((i) => i.details?.clashes)).toEqual([`host+${key}`]);
  });

  it('params and host together are fine, and so is each alone', () => {
    expect(itemParamIssues(scene([item('i1', { params: { width: 1 }, host }), item('i2', { params: {} }), item('i3', { host })]))).toEqual([]);
    expect(itemParamIssues(scene([item('i1'), item('i2', { config })]))).toEqual([]);
  });

  it('validateScene reports it as a BLOCK and nothing for an old scene', () => {
    const bad = validateScene(room, scene([item('i1', { params: { width: 1 }, config })]), products, { skipWalkway: true });
    expect(bad.issues.filter((i) => i.code === 'PARAM_EXCLUSIVE')).toHaveLength(1);
    const old = validateScene(room, scene([item('i1')]), products, { skipWalkway: true });
    expect(old.issues.map((i) => i.code)).not.toContain('PARAM_EXCLUSIVE');
  });
});
