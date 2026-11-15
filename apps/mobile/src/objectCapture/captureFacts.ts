/**
 * OC-07 07e: what the phone shot, as the native module keeps it beside a capture (strings in its meta.json) and as the
 * model upload sends it (`captureFacts`, one JSON text field). The server parses the same closed shape strictly; a capture
 * without the facts (made before this build) sends nothing, which the server reads as "unknown", never as "complete".
 */
export type CaptureFactsRecord = {
  captureFactsVersion?: string;
  captureUserCompletedScanPass?: string;
  captureShotsTaken?: string;
  captureScanPasses?: string;
  captureCompletedScanPasses?: string;
};
export type CaptureFacts = {
  schemaVersion: 1;
  /** At least one scan pass of the capture was completed. */
  userCompletedScanPass: boolean;
  shotsTaken: number;
  /** Passes begun. */
  scanPasses: number;
  completedScanPasses: number;
};

const integer = (value: unknown, min: number, max: number): number | null => {
  if (typeof value !== 'string' || !/^\d{1,5}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : null;
};

/** The facts of a reconstruction result or a stored capture's meta, or undefined when they are absent or not consistent. */
export function captureFactsOf(record: CaptureFactsRecord | null | undefined): CaptureFacts | undefined {
  if (!record || record.captureFactsVersion !== '1') return undefined;
  const completed = record.captureUserCompletedScanPass;
  if (completed !== 'true' && completed !== 'false') return undefined;
  const shotsTaken = integer(record.captureShotsTaken, 0, 10_000);
  const scanPasses = integer(record.captureScanPasses, 1, 100);
  const completedScanPasses = integer(record.captureCompletedScanPasses, 0, 100);
  if (shotsTaken === null || scanPasses === null || completedScanPasses === null) return undefined;
  if (completedScanPasses > scanPasses || (completedScanPasses > 0) !== (completed === 'true')) return undefined;
  return { schemaVersion: 1, userCompletedScanPass: completed === 'true', shotsTaken, scanPasses, completedScanPasses };
}
