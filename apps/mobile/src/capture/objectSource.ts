/**
 * MANUAL marks and DETECTOR boxes are placed by us, not measured by RoomPlan: their size, removal and
 * anchor-filtered retype are editable. Legacy objects without `source` are RoomPlan scans.
 */
export function isPlacedCaptureObject(object: { source?: string }): boolean {
  return object.source === 'MANUAL' || object.source === 'DETECTOR';
}
