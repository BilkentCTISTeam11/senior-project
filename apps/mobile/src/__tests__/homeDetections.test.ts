import { sampleScanV2 } from '../capture/sample';
import { acceptDetectedSuggestions } from '../capture/store';
import { countDetectorObjects, homeRoomMarks, planHomeDetections, withoutDetectorObjects, withRoomMarks } from '../capture/homeDetections';
import type { CaptureMark } from '../capture/types';

const manual: CaptureMark = { key: 'textiles.curtain', anchor: 'WALL', surface: 'wall', position: [1, 1, 0], method: 'capturedRoom', reseated: true };
const detected: CaptureMark = { key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [2.5, 0, 2], method: 'detector', reseated: true, origin: 'detected', size: [0.5, 0.8] };
const field = (items: unknown[], state = 'committed') => ({ version: 1, state, items });

describe('homeRoomMarks (M9-2 §6.3 validator)', () => {
  it('accepts version 1 with at most 100 object items', () => {
    expect(homeRoomMarks(field([manual, detected]))).not.toBeNull();
    expect(homeRoomMarks(field(new Array(100).fill(manual)))).not.toBeNull();
  });
  it.each([
    ['absent', undefined], ['null', null], ['an array', []], ['a string', 'x'], ['version 2', { version: 2, items: [] }],
    ['no items array', { version: 1 }], ['101 items', field(new Array(101).fill(manual))], ['a non-object item', field([manual, null])], ['an array item', field([[]])],
  ])('treats %s as absent', (_name, value) => expect(homeRoomMarks(value)).toBeNull());
});

describe('planHomeDetections', () => {
  it('sends manual items always and detected items only while allowed', () => {
    expect(planHomeDetections(field([manual, detected]), true)).toEqual({ present: true, manual: [manual], detected: [detected] });
    expect(planHomeDetections(field([manual, detected]), false)).toEqual({ present: true, manual: [manual], detected: [], reason: 'NO_CONSENT' });
  });
  it('names the reason of a late, failed or stripped field, and none for a committed room without detections', () => {
    expect(planHomeDetections(field([manual], 'late'), true).reason).toBe('LATE');
    expect(planHomeDetections(field([manual], 'failed'), true).reason).toBe('FAILED');
    expect(planHomeDetections(field([manual], 'stripped'), true).reason).toBe('NO_CONSENT');
    expect(planHomeDetections(field([manual]), true)).not.toHaveProperty('reason');
    expect(planHomeDetections(field([manual]), false)).not.toHaveProperty('reason');
  });
  it('is not present without a valid field', () => {
    expect(planHomeDetections({ version: 3 }, true)).toEqual({ present: false, manual: [], detected: [] });
  });
});

describe('withRoomMarks', () => {
  it('returns a copy with the items appended and leaves the original scan untouched', () => {
    const scan = sampleScanV2();
    const before = JSON.stringify(scan);
    const merged = withRoomMarks(scan, [manual, detected]);
    expect(merged).not.toBe(scan);
    expect((merged as typeof scan).marks).toEqual([manual, detected]);
    expect(JSON.stringify(scan)).toBe(before);
    expect(withRoomMarks({ ...scan, marks: [manual] }, [detected])).toMatchObject({ marks: [manual, detected] });
  });
  it('returns the scan itself without items', () => {
    const scan = sampleScanV2();
    expect(withRoomMarks(scan, [])).toBe(scan);
  });
});

describe('countDetectorObjects and withoutDetectorObjects', () => {
  it('counts the DETECTOR objects of a loosely typed response document', () => {
    expect(countDetectorObjects({ capturedObjects: [{ source: 'DETECTOR' }, { source: 'MANUAL' }, null, { source: 'DETECTOR' }] })).toBe(2);
    expect(countDetectorObjects(undefined)).toBe(0);
    expect(countDetectorObjects({ capturedObjects: 'x' })).toBe(0);
  });
  it('removes DETECTOR objects from a body, or answers null when it sends none', () => {
    const body = { name: 'a', capturedObjects: [{ source: 'ROOMPLAN' }, { source: 'DETECTOR' }, { source: 'MANUAL' }] };
    expect(withoutDetectorObjects(body)).toEqual({ name: 'a', capturedObjects: [{ source: 'ROOMPLAN' }, { source: 'MANUAL' }] });
    expect(body.capturedObjects).toHaveLength(3);
    expect(withoutDetectorObjects({ capturedObjects: [{ source: 'MANUAL' }] })).toBeNull();
  });
});

describe('acceptDetectedSuggestions', () => {
  it('clears suggested on detected entries only and keeps tier and overlap', () => {
    const meta = { openings: [], objects: [{ manual: true as const }, { sourceId: 'rp' }, { detected: true as const, suggested: true as const, tier: 'low' as const, overlap: 'roomPlan' as const }, { detected: true as const, suggested: true as const }] };
    const accepted = acceptDetectedSuggestions(meta);
    expect(accepted.objects).toEqual([{ manual: true }, { sourceId: 'rp' }, { detected: true, tier: 'low', overlap: 'roomPlan' }, { detected: true }]);
    expect(meta.objects[2]).toHaveProperty('suggested');
  });
});
