import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { colorName, deltaE76, wallEdgeColors, rawScanHasColors } from '../capture/colors';
import type { CaptureElement } from '../capture/types';
import type { Vec2 } from '@keyif/scene-schema';
const wall = (id: string, x: number, z: number, width: number, hex: string | undefined, yaw = 0): CaptureElement => ({
  identifier: id, dimensions: { x: width, y: 2.7, z: 0.1 }, transform: captureTransform(x, 1.35, z, yaw), colorHex: hex,
});
const project = (p: { x: number; z: number }): Vec2 => [p.x, p.z];
it('assigns simplified edges by overlap and rejects only substantial conflicting contributors', () => {
  const polygon: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
  const long = wall('long', 2.5, 0, 5, '#888888');
  expect(wallEdgeColors([long, wall('small', 1, 0, 1, '#ff0000')], polygon, project, project).walls).toEqual([{ wallIndex: 0, colorHex: '#888888' }]);
  expect(wallEdgeColors([long, wall('second', 1.5, 0, 2, '#898989')], polygon, project, project).walls).toEqual([{ wallIndex: 0, colorHex: '#888888' }]);
  expect(wallEdgeColors([long, wall('second', 1.5, 0, 2, '#ff0000')], polygon, project, project)).toEqual({});
  expect(wallEdgeColors([wall('far', 2.5, 0.31, 5, '#888888')], polygon, project, project)).toEqual({});
  expect(deltaE76('#888888', '#898989')).toBeLessThan(10);
  expect(deltaE76('#888888', '#ff0000')).toBeGreaterThan(10);
});
it('maps a curved wall chord and L-shaped outline without inventing edges from raw walls', () => {
  const curved: Vec2[] = [[0, 0], [2, 0.15], [4, 0], [4, 3], [0, 3]];
  const colors = wallEdgeColors([wall('curve', 2, 0, 4, '#123456')], curved, project, project).walls!;
  expect(colors.map((v) => v.wallIndex)).toEqual([0, 1]);
  const raw = sampleScanV2();
  raw.floors[0]!.polygonCorners = [[0, 0], [5, 0], [5, 2], [2, 2], [2, 4], [0, 4]].map(([x, z]) => ({ x: x!, y: 0, z: z! }));
  raw.walls = [wall('south', 2.5, 0, 5, '#123456'), wall('inner', 3.5, 2, 3, '#abcdef')].map((w) => ({ ...w, confidence: 'high', story: 0, completedEdges: [] }));
  expect(normalizeCapture(raw).input.surfaceColors!.walls).toEqual([{ wallIndex: 0, colorHex: '#123456' }, { wallIndex: 2, colorHex: '#abcdef' }]);
});
it('lowercases valid colours, ignores malformed hex, carries marks, and gives glass doors no colour', () => {
  const raw = sampleScanV2();
  raw.surfaceColors = { floor: '#AABBCC', ceiling: '#fff' };
  raw.walls[0]!.colorHex = '#123456'; raw.walls[1]!.colorHex = 'invalid';
  raw.objects[0]!.colorHex = '#AA1234'; raw.objects[1]!.colorHex = '#12345600';
  raw.marks = [
    { key: 'textiles.rug', anchor: 'FLOOR', surface: 'floor', position: [2, 0, 2], method: 'capturedRoom', reseated: true, colorHex: '#334455' },
    { key: 'openings.glass_door', anchor: 'WALL', surface: 'wall', position: [1, 1, 0], method: 'capturedRoom', reseated: true, colorHex: '#ffffff' },
  ];
  const { input } = normalizeCapture(raw);
  expect(input.surfaceColors).toEqual({ floor: '#aabbcc', walls: [{ wallIndex: 0, colorHex: '#123456' }] });
  expect(input.capturedObjects[0]).toMatchObject({ source: 'MANUAL', colorHex: '#334455' });
  expect(input.capturedObjects[1]!.colorHex).toBe('#aa1234');
  expect(input.capturedObjects[2]!).not.toHaveProperty('colorHex');
  expect(input.openings.every((o) => !('colorHex' in o))).toBe(true);
  expect(normalizeCapture(sampleScanV2()).input).not.toHaveProperty('surfaceColors');
});
it('uses a fourteen-name hue/lightness table', () => {
  expect(colorName('#dddddd')).toBe('lightGray');
  expect(colorName('#ff0000')).toBe('red');
  expect(colorName('#000000')).toBe('black');
  expect(colorName('#ffffff')).toBe('white');
});

it('ranks uncoloured walls before short coloured stubs', () => {
  const polygon: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  expect(wallEdgeColors([wall('stub', 0.2, 0, 0.4, '#ff0000'), wall('whole', 2, 0, 4, undefined)], polygon, project, project)).toEqual({});
});
it('names brown and beige reference colours', () => {
  expect(colorName('#8b5a2b')).toBe('brown');
  expect(colorName('#d8c8a8')).toBe('beige');
  expect(colorName('#ff8000')).toBe('orange');
});
it('detects colour key presence anywhere in raw JSON, including discarded marks', () => {
  expect(rawScanHasColors({ marks: [{ colorHex: '#123456' }] })).toBe(true);
  expect(rawScanHasColors({ nested: [{ surfaceColors: {} }] })).toBe(true);
  expect(rawScanHasColors({ colorHex: 'malformed' })).toBe(true);
  expect(rawScanHasColors(sampleScanV2())).toBe(false);
});
