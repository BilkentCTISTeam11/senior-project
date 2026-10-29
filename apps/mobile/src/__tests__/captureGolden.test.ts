import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  distancePointToSegment,
  pointInPolygon,
  polygonArea,
  validatePolygon,
  wallsOf,
} from '@keyif/scene-engine';
import { RoomDocumentSchema, type Vec2 } from '@keyif/scene-schema';
import { normalizeCapture } from '../capture/normalizeCapture';
import type { CaptureResult } from '../capture/types';
import manifest from '../capture/__fixtures__/roomplan/manifest.json';

interface GoldenRoom {
  version?: 1 | 2;
  file: string;
  device: string;
  recordedAt: string;
  wallLengths: number[];
  ceilingHeight: number;
  floorArea: number;
  lengthTolerance: number;
  areaTolerance: number;
  openingCount: number;
  objectCount: number;
  warningCodes: string[];
  expectedKeys?: string[];
}
const rooms = manifest as GoldenRoom[];
if (!rooms.length) {
  test.todo('record 2–3 real rooms on the iPhone 17 Pro and populate the RoomPlan manifest');
} else {
  it('has 2–3 measured real recordings', () => {
    expect(rooms.length).toBeGreaterThanOrEqual(2);
    expect(rooms.length).toBeLessThanOrEqual(3);
    expect(new Set(rooms.map((room) => room.file)).size).toBe(rooms.length);
  });
  it.each(rooms)('normalizes real scan $file against its measurements', (golden) => {
    expect(golden.device).toBe('iPhone 17 Pro');
    expect(golden.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(golden.file).toMatch(/^[a-zA-Z0-9_-]+\.json$/);
    expect(golden.lengthTolerance).toBeGreaterThan(0);
    expect(golden.areaTolerance).toBeGreaterThan(0);
    const raw = JSON.parse(
      readFileSync(resolve(__dirname, '../capture/__fixtures__/roomplan', golden.file), 'utf8'),
    ) as CaptureResult;
    const v2 = raw.version === 2;
    expect(Object.keys(raw).sort()).toEqual(
      [
        'doors',
        'floors',
        'objects',
        'openings',
        'version',
        'walls',
        'windows',
        ...(v2 ? ['sections', 'story', 'session'] : []),
      ].sort(),
    );
    expect(raw.version).toBe(golden.version ?? 1);
    const baseKeys = ['identifier', 'parentIdentifier', 'transform', 'dimensions'];
    const surfaceKeys = [
      ...baseKeys,
      ...(v2 ? ['confidence', 'story', 'completedEdges', 'polygonCorners', 'curve'] : []),
    ];
    const categories = [
      { elements: [...raw.walls, ...raw.windows, ...raw.openings], allowed: surfaceKeys },
      { elements: raw.doors, allowed: [...surfaceKeys, 'isOpen'] },
      {
        elements: raw.objects,
        allowed: [...baseKeys, 'category', ...(v2 ? ['confidence', 'story', 'attributes'] : [])],
      },
    ];
    for (const { elements, allowed } of categories) {
      for (const element of elements) {
        expect(element.identifier).toEqual(expect.any(String));
        expect(element.transform).toHaveLength(16);
        expect(element.transform.every(Number.isFinite)).toBe(true);
        expect(Object.keys(element.dimensions).sort()).toEqual(['x', 'y', 'z']);
        expect(Object.keys(element).every((key) => allowed.includes(key))).toBe(true);
      }
    }
    for (const floor of raw.floors) {
      expect(Object.keys(floor).sort()).toEqual(
        ['polygonCorners', 'transform', ...(v2 ? ['confidence', 'story'] : [])].sort(),
      );
      expect(floor.transform).toHaveLength(16);
      expect(floor.polygonCorners.length).toBeGreaterThanOrEqual(3);
      floor.polygonCorners.forEach((point) =>
        expect(Object.keys(point).sort()).toEqual(['x', 'y', 'z']),
      );
    }
    if (raw.version === 2) {
      raw.sections.forEach((section) => {
        expect(Object.keys(section).sort()).toEqual(['center', 'label', 'story']);
        expect(Object.keys(section.center).sort()).toEqual(['x', 'y', 'z']);
      });
      expect(Object.keys(raw.session).sort()).toEqual(['durationSeconds', 'instructions']);
      const instructionKeys = [
        'moveCloseToWall',
        'moveAwayFromWall',
        'slowDown',
        'turnOnLight',
        'lowTexture',
      ];
      expect(
        Object.keys(raw.session.instructions).every((key) => instructionKeys.includes(key)),
      ).toBe(true);
      Object.values(raw.session.instructions).forEach((stats) =>
        expect(Object.keys(stats).sort()).toEqual(['seconds', 'transitions']),
      );
      const attributeKeys = [
        'chairType',
        'chairLegType',
        'chairArmType',
        'chairBackType',
        'sofaType',
        'tableType',
        'tableShapeType',
        'storageType',
      ];
      raw.objects.forEach((object) => {
        if (object.attributes) {
          expect(Object.keys(object.attributes).every((key) => attributeKeys.includes(key))).toBe(
            true,
          );
        }
      });
      for (const surface of [...raw.walls, ...raw.doors, ...raw.windows, ...raw.openings]) {
        if (surface.curve) {
          expect(Object.keys(surface.curve).sort()).toEqual([
            'centerX',
            'centerY',
            'endAngle',
            'radius',
            'startAngle',
          ]);
        }
        surface.polygonCorners?.forEach((point) =>
          expect(Object.keys(point).sort()).toEqual(['x', 'y', 'z']),
        );
      }
    }
    const { input, warnings, meta } = normalizeCapture(raw);
    expect(validatePolygon(input.floorPolygon)).toEqual([]);
    const walls = wallsOf(input.floorPolygon);
    const actualLengths = walls.map((wall) => wall.length).sort((a, b) => a - b);
    const measuredLengths = [...golden.wallLengths].sort((a, b) => a - b);
    expect(actualLengths).toHaveLength(measuredLengths.length);
    actualLengths.forEach((length, i) => {
      expect(Math.abs(length - measuredLengths[i]!)).toBeLessThanOrEqual(golden.lengthTolerance);
    });
    expect(Math.abs(input.ceilingHeight - golden.ceilingHeight)).toBeLessThanOrEqual(
      golden.lengthTolerance,
    );
    expect(Math.abs(polygonArea(input.floorPolygon) - golden.floorArea)).toBeLessThanOrEqual(
      golden.areaTolerance,
    );
    expect(input.openings).toHaveLength(golden.openingCount);
    expect(input.capturedObjects).toHaveLength(golden.objectCount);
    if (golden.expectedKeys) expect(golden.expectedKeys).toHaveLength(golden.objectCount);
    expect(warnings.map((warning) => warning.code).sort()).toEqual([...golden.warningCodes].sort());
    expect(input.floorPolygon.length).toBeLessThanOrEqual(40);
    expect(input.ceilingHeight).toBeGreaterThanOrEqual(2);
    expect(input.ceilingHeight).toBeLessThanOrEqual(6);
    expect(input.openings.length).toBeLessThanOrEqual(20);
    expect(input.capturedObjects.length).toBeLessThanOrEqual(150);
    for (const opening of input.openings) {
      expect(walls[opening.wallIndex]).toBeDefined();
      expect(opening.offset).toBeGreaterThanOrEqual(0);
      expect(opening.offset + opening.width).toBeLessThanOrEqual(
        walls[opening.wallIndex]!.length + 1e-6,
      );
      for (const dimension of [opening.width, opening.height]) {
        expect(dimension).toBeGreaterThanOrEqual(0.3);
        expect(dimension).toBeLessThanOrEqual(6);
      }
      expect(opening.sillHeight).toBeGreaterThanOrEqual(0);
      expect(opening.sillHeight).toBeLessThanOrEqual(3);
    }
    for (const [index, object] of input.capturedObjects.entries()) {
      const source = raw.objects.find((o) => o.identifier === meta.objects[index]!.sourceId)!;
      expect(object.rawCategory).toBe(source.category.trim().toLowerCase());
      expect(object.category).toBe(meta.objects[index]?.classification?.key);
      if (golden.expectedKeys) expect(object.category).toBe(golden.expectedKeys[index]);
      expect(object.category.length).toBeLessThanOrEqual(40);
      expect(object.source).toBe('ROOMPLAN');
      expect(object).not.toHaveProperty('anchor');
      expect(object).not.toHaveProperty('attributes');
      const centre: Vec2 = [object.position.x, object.position.z];
      const nearBoundary = walls.some(
        (wall) => distancePointToSegment(centre, wall.start, wall.end) <= 0.2 + 1e-6,
      );
      expect(pointInPolygon(centre, input.floorPolygon) || nearBoundary).toBe(true);
      for (const dimension of [object.width, object.depth, object.height]) {
        expect(dimension).toBeGreaterThanOrEqual(0.05);
        expect(dimension).toBeLessThanOrEqual(10);
      }
    }
    expect(
      RoomDocumentSchema.safeParse({
        schemaVersion: 1,
        source: 'CAPTURE',
        originClass: 'A',
        ...input,
        openings: input.openings.map((o, i) => ({ ...o, id: `opening-${i}` })),
        capturedObjects: input.capturedObjects.map((o, i) => ({ ...o, id: `object-${i}` })),
      }).success,
    ).toBe(true);
  });
}
