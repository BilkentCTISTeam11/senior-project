import { describeScanOpenings, excludeScanOpenings, originalOpeningIndex, remainingScanOpenings, sanitizeExcluded, scanOpeningCount } from '../capture/openingExclusions';
import { sampleScanV2 } from '../capture/sample';

it('numbers doors, then windows, then openings and describes only the asked entries', () => {
  const scan = sampleScanV2();
  scan.openings = [{ ...scan.doors[0]!, identifier: 'passage', dimensions: { x: 1, y: 2, z: 0.1 } }];
  const all = describeScanOpenings(scan, Array.from({ length: scan.doors.length + scan.windows.length + 1 }, (_, i) => i));
  expect(all.map((item) => item.type)).toEqual([...scan.doors.map(() => 'DOOR'), ...scan.windows.map(() => 'WINDOW'), 'OPENING']);
  expect(describeScanOpenings(scan, [all.length - 1])).toEqual([{ index: all.length - 1, type: 'OPENING', width: 1, height: 2 }]);
});
it('excludes by original number without mutating the scan, and maps back to the original numbers', () => {
  const scan = sampleScanV2();
  const without = excludeScanOpenings(scan, [scan.doors.length]);
  expect(scan).toEqual(sampleScanV2());
  expect(without.windows).toHaveLength(scan.windows.length - 1);
  expect(without.doors).toHaveLength(scan.doors.length);
  expect(excludeScanOpenings(scan, undefined)).toBe(scan);
  expect(originalOpeningIndex(0, [0])).toBe(1);
  expect(originalOpeningIndex(2, [0, 2])).toBe(4);
  expect(originalOpeningIndex(1, undefined)).toBe(1);
});
it('sanitises excluded numbers on read (integers in range, unique, sorted) and lists the remaining entries', () => {
  const scan = sampleScanV2();
  const count = scanOpeningCount(scan);
  expect(sanitizeExcluded(scan, [1, 1, -1, 0.5, count, 'x', null, 0])).toEqual([0, 1]);
  expect(sanitizeExcluded(scan, 'nope')).toEqual([]);
  expect(remainingScanOpenings(scan, [0]).map((entry) => entry.index)).toEqual(Array.from({ length: count - 1 }, (_, i) => i + 1));
});
