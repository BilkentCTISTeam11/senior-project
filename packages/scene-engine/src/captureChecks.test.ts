import { expect, it } from 'vitest';
import { RoomDocumentSchema, type CapturedObject, type RoomDocument } from '@keyif/scene-schema';
import { captureChecks, captureReport, captureReportView, captureStatus, roomCaptureFingerprint } from './captureChecks';
const room = (): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    floorPolygon: [
      [0, 0],
      [5, 0],
      [5, 5],
      [0, 5],
    ],
    ceilingHeight: 3,
  });
const object = (extra: Partial<CapturedObject> = {}): CapturedObject => ({
  id: 'obj',
  category: 'seating.sofa',
  position: { x: 2, y: 0, z: 2 },
  width: 1,
  depth: 1,
  height: 1,
  rotationY: 0,
  visible: true,
  userCorrected: false,
  ...extra,
});
const codes = (r: RoomDocument) => captureChecks(r).items.map((i) => i.code);
it('valid room and ceiling boundaries, including clamp endpoints; no reachable rejection', () => {
  for (const height of [2.3, 3, 4])
    expect(captureChecks({ ...room(), ceilingHeight: height }).items).toEqual([]);
  for (const height of [2, 2.299, 4.001, 6]) {
    const report = captureChecks({ ...room(), ceilingHeight: height });
    expect(report.items[0]?.code).toBe('CEILING_HEIGHT');
    expect(captureStatus(report.items)).toBe('NEEDS_USER');
  }
});
it('DOOR only, clear widths inclusive 0.55–2; high sill is INFO; local ceiling including tray frame', () => {
  const r = room();
  r.openings = [
    {
      id: 'o',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.55,
      height: 2,
      sillHeight: 0,
      offset: 0.5,
      swing: 'NONE',
    },
  ];
  for (const width of [0.55, 1, 2])
    expect(codes({ ...r, openings: [{ ...r.openings[0]!, width }] })).toEqual([]);
  for (const width of [0.549, 2.001])
    expect(codes({ ...r, openings: [{ ...r.openings[0]!, width }] })).toContain('DOOR_WIDTH');
  r.openings[0] = { ...r.openings[0]!, type: 'WINDOW', width: 0.4, sillHeight: 1.501, height: 0.5 };
  expect(captureStatus(captureChecks(r).items)).toBe('VALIDATED');
  expect(codes(r)).toEqual(['WINDOW_SILL']);
  r.ceilingFrame = { width: 0.2, elevation: 1 };
  expect(codes(r)).toContain('OPENING_ABOVE_CEILING');
  r.openings[0].sillHeight = 1.5;
  expect(codes(r)).not.toContain('OPENING_ABOVE_CEILING');
});
it('thin interior walls ask, columns and 8cm walls pass; no raised-area multiple rule', () => {
  const r = room();
  r.structures = [
    { id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 1, depth: 0.079, rotationY: 0 },
  ];
  expect(codes(r)).toContain('WALL_THICKNESS');
  r.structures[0]!.depth = 0.08;
  r.raisedAreas = [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.31 }];
  expect(codes(r)).toEqual([]);
  r.structures[0]!.depth = 0.05;
  r.structures[0]!.kind = 'COLUMN';
  expect(codes(r)).toEqual([]);
});
it('corners only 3 < delta <= 10, both walls >=30cm; deliberate and short-wall corners ignored', () => {
  for (const [degrees, ask] of [
    [3, false],
    [3.1, true],
    [10, true],
    [10.1, false],
    [45, false],
  ] as const) {
    const radians = (degrees * Math.PI) / 180;
    const r = room();
    r.floorPolygon = [
      [0, 0],
      [5, 0],
      [5 + 5 * Math.tan(radians), 5],
      [0, 5],
    ];
    expect(codes(r).includes('CORNER_ANGLE')).toBe(ask);
  }
  const r = room();
  r.floorPolygon = [
    [0, 0],
    [0.2, 0],
    [0.3, 0.2],
    [0, 0.2],
  ];
  expect(codes(r)).not.toContain('CORNER_ANGLE');
});
it('visible objects, floor/ceiling levels, effective anchors and strict 5cm crossing', () => {
  const r = room();
  r.capturedObjects = [object({ position: { x: 8, y: 0, z: 2 }, visible: false })];
  expect(codes(r)).toEqual([]);
  r.capturedObjects[0]!.visible = true;
  expect(codes(r)).toContain('OBJECT_OUTSIDE');
  expect(codes(r)).toContain('OBJECT_WALL_CROSSING');
  for (const [x, crossing] of [
    [0.45, false],
    [0.449, true],
  ] as const) {
    r.capturedObjects = [object({ position: { x, y: 0, z: 2 } })];
    expect(codes(r).includes('OBJECT_WALL_CROSSING')).toBe(crossing);
  }
  r.raisedAreas = [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.5 }];
  r.capturedObjects = [object({ position: { x: 2, y: 0.5, z: 2 } })];
  expect(codes(r)).toEqual([]);
  r.capturedObjects[0]!.position.y = 0;
  expect(codes(r)).toContain('OBJECT_OUTSIDE');
});
it('ceiling/sconce anchors, dropped local ceiling, and spot gap strict 10cm INFO', () => {
  const r = room();
  r.ceilingAreas = [{ id: 'c', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2 }];
  r.capturedObjects = [
    object({ category: 'lighting.chandelier', height: 0.5, position: { x: 2, y: 2.3, z: 2 } }),
  ];
  expect(codes(r)).toEqual([]);
  r.capturedObjects[0]!.position.y = 2;
  expect(codes(r)).toContain('OBJECT_ANCHOR');
  r.capturedObjects = [
    object({ category: 'lighting.spotlight', height: 0.1, position: { x: 2, y: 2.6, z: 2 } }),
  ];
  expect(codes(r)).not.toContain('SPOT_CEILING_GAP');
  r.capturedObjects[0]!.position.y = 2.599;
  expect(captureChecks(r).items.find((i) => i.code === 'SPOT_CEILING_GAP')?.severity).toBe('INFO');
  r.capturedObjects = [object({ anchor: 'WALL' })];
  expect(codes(r)).toContain('OBJECT_ANCHOR');
  r.capturedObjects[0]!.position.x = 0.2;
  expect(codes(r)).not.toContain('OBJECT_ANCHOR');
});
it('confirmation survives stable key and fingerprint only, including reordered JSON', () => {
  const r = room();
  r.structures = [
    { id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 1, depth: 0.05, rotationY: 0 },
  ];
  const previous = captureChecks(r);
  previous.items[0]!.confirmedAt = '2026-10-17T12:00:00.000Z';
  expect(captureStatus(captureChecks(r, previous).items)).toBe('VALIDATED');
  const s = r.structures[0]!;
  r.structures = [
    {
      rotationY: s.rotationY,
      depth: s.depth,
      width: s.width,
      z: s.z,
      x: s.x,
      shape: s.shape,
      kind: s.kind,
      id: s.id,
    },
  ];
  expect(captureChecks(r, previous).items[0]?.confirmedAt).toBeTruthy();
  r.structures[0]!.depth = 0.06;
  expect(captureChecks(r, previous).items[0]?.confirmedAt).toBeUndefined();
});
it('corner identity follows its vertex/adjacent lengths after inserting an earlier vertex', () => {
  const r = room();
  r.floorPolygon = [
    [0, 0],
    [5, 0],
    [5.5, 5],
    [0, 5],
  ];
  const previous = captureChecks(r);
  previous.items.forEach((i) => {
    i.confirmedAt = '2026-10-17T12:00:00.000Z';
  });
  const key = previous.items.find((i) => i.target.index === 1)!.key;
  r.floorPolygon.splice(0, 0, [0, 2]);
  const item = captureChecks(r, previous).items.find((i) => i.key === key);
  expect(item?.target.index).toBe(2);
  expect(item?.confirmedAt).toBeTruthy();
});
it('status precedence and 50-item cap; rule failure is CHECK_ERROR and other rules continue', () => {
  const report = captureChecks({ ...room(), ceilingHeight: 2 });
  expect(captureStatus([{ ...report.items[0]!, confirmedAt: 'yes' }])).toBe('VALIDATED');
  expect(captureStatus([...report.items, { ...report.items[0]!, severity: 'REJECT' }])).toBe(
    'REJECTED',
  );
  const full = captureReport(
    Array.from({ length: 70 }, (_, i) => ({ ...report.items[0]!, key: `question-${i}` })),
  );
  expect(full.items).toHaveLength(70);
  const view = captureReportView(full);
  expect(view.items).toHaveLength(50);
  full.items.slice(0, 50).forEach((i) => {
    i.confirmedAt = 'yes';
  });
  expect(captureReportView(full).items[0]!.key).toBe('question-50');
  expect(captureStatus(full.items)).toBe('NEEDS_USER');
});
it('a throwing rule becomes INFO CHECK_ERROR without exposing exception data', () => {
  const r = room();
  Object.defineProperty(r, 'ceilingHeight', {
    get() {
      throw new Error('private scan');
    },
  });
  const report = captureChecks(r);
  expect(report.items).toEqual([
    expect.objectContaining({ code: 'CHECK_ERROR', severity: 'INFO', params: {} }),
  ]);
  expect(JSON.stringify(report)).not.toContain('private scan');
  expect(captureStatus(report.items)).toBe('VALIDATED');
});
it('a furniture edge crossing a concave notch is detected even when corners and midpoints are inside', () => {
  const r = room();
  r.floorPolygon = [
    [0, 0],
    [5, 0],
    [5, 5],
    [1.7, 5],
    [1.7, 2],
    [1.5, 2],
    [1.5, 5],
    [0, 5],
  ];
  r.capturedObjects = [object({ width: 4, depth: 0.4, position: { x: 2, y: 0, z: 3 } })];
  expect(codes(r)).toContain('OBJECT_WALL_CROSSING');
});
it('opening ceiling checks the whole span, not only its midpoint', () => {
  const r = room();
  r.ceilingAreas = [{ id: 'c', x: 0.5, z: 0, width: 0.1, depth: 1, elevation: 0.7 }];
  r.openings = [
    {
      id: 'o',
      wallIndex: 0,
      type: 'OPENING',
      offset: 0.5,
      width: 2,
      height: 2.5,
      sillHeight: 0,
      swing: 'NONE',
    },
  ];
  expect(codes(r)).toContain('OPENING_ABOVE_CEILING');
});
it('a chandelier with an explicitly wrong floor anchor still asks about its surface', () => {
  const r = room();
  r.capturedObjects = [object({ category: 'lighting.chandelier', anchor: 'FLOOR' })];
  expect(codes(r)).toContain('OBJECT_ANCHOR');
});
it('opening/object confirmations drop on target replacement or geometry change', () => {
  const r = room();
  r.openings = [
    {
      id: 'o',
      type: 'DOOR',
      wallIndex: 0,
      offset: 1,
      width: 0.5,
      height: 2,
      sillHeight: 0,
      swing: 'NONE',
    },
  ];
  r.capturedObjects = [object({ position: { x: 8, y: 0, z: 2 } })];
  const previous = captureChecks(r);
  previous.items.forEach((i) => {
    i.confirmedAt = '2026-10-17T12:00:00.000Z';
  });
  expect(captureChecks(r, previous).items.every((i) => i.confirmedAt)).toBe(true);
  r.openings[0]!.id = 'new-id';
  r.capturedObjects[0]!.position.x = 9;
  expect(captureChecks(r, previous).items.every((i) => !i.confirmedAt)).toBe(true);
});
it('nearly-square concave L corners ask for either polygon winding', () => {
  const r = room();
  // At [2,2], the reflex interior angle is 266° (the folded angle is 94°).
  r.floorPolygon = [
    [0, 0],
    [4, 0],
    [4, 2],
    [2, 2],
    [2 - 2 * Math.tan((4 * Math.PI) / 180), 4],
    [0, 4],
  ];
  for (const polygon of [r.floorPolygon, [...r.floorPolygon].reverse()]) {
    const report = captureChecks({ ...r, floorPolygon: polygon });
    const corner = report.items.find(
      (i) =>
        i.code === 'CORNER_ANGLE' &&
        i.target.index === polygon.findIndex((p) => p[0] === 2 && p[1] === 2),
    );
    expect(corner).toBeDefined();
    expect(Math.abs(corner!.params.angle! - 90)).toBeCloseTo(4);
  }
});
it('CHECK_ERROR keys identify each failing target and rule without exception text', () => {
  const r = room();
  r.capturedObjects = ['first', 'second'].map((id) => object({ id }));
  for (const o of r.capturedObjects)
    Object.defineProperty(o, 'position', {
      get() {
        throw new Error('Private scan');
      },
    });
  const errors = captureChecks(r).items;
  expect(errors.map((i) => i.key)).toEqual([
    'CHECK_ERROR:object:first:OBJECT_INSIDE',
    'CHECK_ERROR:object:first:OBJECT_ANCHOR',
    'CHECK_ERROR:object:second:OBJECT_INSIDE',
    'CHECK_ERROR:object:second:OBJECT_ANCHOR',
    'CHECK_ERROR:room:room:OBJECT_OVERLAP',
  ]);
  expect(errors.map((i) => i.target.id)).toEqual(['first', 'first', 'second', 'second', undefined]);
  expect(JSON.stringify(errors)).not.toContain('Private scan');
});
it('minting wall ids (CV3-01a) does not change the room capture fingerprint', () => {
  const plain = room();
  const walls = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  expect(roomCaptureFingerprint({ ...plain, walls })).toBe(roomCaptureFingerprint(plain));
  expect(roomCaptureFingerprint({ ...plain, walls, ceilingHeight: 2.9 })).not.toBe(roomCaptureFingerprint(plain));
});
it('LV-8a: display-only area keys (groupId, preset) do not change the room capture fingerprint; geometry does', () => {
  const plain = room();
  const area = { id: 'a', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.1 };
  const base = { ...plain, raisedAreas: [area], ceilingAreas: [area] };
  const grouped = {
    ...plain,
    raisedAreas: [{ ...area, groupId: 'g', preset: { kind: 'GRID', params: { n: 2 } } }],
    ceilingAreas: [{ ...area, groupId: 'g' }],
  };
  expect(roomCaptureFingerprint(grouped)).toBe(roomCaptureFingerprint(base));
  expect(roomCaptureFingerprint({ ...grouped, raisedAreas: [{ ...grouped.raisedAreas[0]!, width: 2 }] })).not.toBe(
    roomCaptureFingerprint(base),
  );
});
it('adding, changing or removing zones (P3-4) does not change the room capture fingerprint', () => {
  const plain = room();
  const zone = { id: 'z', name: 'Mutfak', roomType: 'KITCHEN' as const, polygon: [[0, 0], [3, 0], [3, 5], [0, 5]] as [number, number][], source: 'USER' as const };
  const base = roomCaptureFingerprint(plain);
  expect(roomCaptureFingerprint({ ...plain, zones: [zone] })).toBe(base);
  expect(roomCaptureFingerprint({ ...plain, zones: [{ ...zone, name: 'Salon', polygon: [[0, 0], [2.5, 0], [2.5, 5], [0, 5]] }] })).toBe(base);
  expect(roomCaptureFingerprint({ ...plain, zones: [] })).toBe(base);
  expect(roomCaptureFingerprint({ ...plain, zones: [zone], floorPolygon: [[0, 0], [5, 0], [5, 6], [0, 6]] })).not.toBe(base);
});
