import {
  captureChecks,
  captureFingerprint,
  type CaptureStatus,
  captureReport,
  captureStatus,
  type CaptureReport,
} from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { ROOM_CAPTURE_JOB_OPTIONS, type ValidateRoomCaptureJob } from '@keyif/jobs';
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';

export interface CaptureRow {
  document: unknown;
  h: string;
  capture_report: CaptureReport | null;
  capture_status: CaptureStatus | null;
}
export interface CaptureDb {
  query(sql: string, values?: unknown[]): Promise<{ rows: CaptureRow[]; rowCount: number | null }>;
}
/** Only DB errors escape and retry. Each attempt reads fresh truth; no updated_at writes. */
export async function validateRoomCapture(
  job: ValidateRoomCaptureJob,
  db: CaptureDb,
  log: Pick<Logger, 'info'>,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await db.query(
      `SELECT document, md5(document::text) h, capture_report, capture_status FROM rooms
      WHERE id = $1 AND deleted_at IS NULL AND source = 'CAPTURE'`,
      [job.roomId],
    );
    const row = read.rows[0];
    if (!row) return;
    let report: CaptureReport;
    // Invalid legacy JSON is a check error too, not a permanently retrying job.
    try {
      report = captureChecks(RoomDocumentSchema.parse(row.document), row.capture_report);
    } catch {
      report = captureReport([
        {
          code: 'CHECK_ERROR',
          key: 'CHECK_ERROR:room:room:DOCUMENT',
          severity: 'INFO',
          target: { kind: 'room' },
          params: {},
          fingerprint: 'DOCUMENT',
        },
      ]);
    }
    const status = captureStatus(report.items);
    const previous = row.capture_report;
    if (
      row.capture_status !== 'PENDING' &&
      row.capture_status === status &&
      previous?.rulesVersion === report.rulesVersion &&
      captureFingerprint(previous.items) === captureFingerprint(report.items)
    )
      return;
    // Only changed results receive a new revision, even if the clock has not advanced.
    if (previous && Date.parse(report.checkedAt) <= Date.parse(previous.checkedAt))
      report.checkedAt = new Date(Date.parse(previous.checkedAt) + 1).toISOString();
    const result = await db.query(
      `UPDATE rooms SET capture_status = $2::"RoomCaptureStatus", capture_report = $3::jsonb
      WHERE id = $1 AND deleted_at IS NULL AND source = 'CAPTURE'
      AND md5(document::text) = $4 AND capture_report IS NOT DISTINCT FROM $5::jsonb`,
      [
        job.roomId,
        status,
        JSON.stringify(report),
        row.h,
        row.capture_report === null ? null : JSON.stringify(row.capture_report),
      ],
    );
    if (result.rowCount) {
      log.info(
        {
          roomId: job.roomId,
          status,
          counts: {
            info: report.items.filter((i) => i.severity === 'INFO').length,
            ask: report.items.filter((i) => i.severity === 'ASK').length,
            reject: report.items.filter((i) => i.severity === 'REJECT').length,
          },
        },
        'room capture checked',
      );
      return;
    }
  }
}

export const ROOM_CAPTURE_SWEEP_MS = 10 * 60_000;
export interface SweepDb {
  query(sql: string): Promise<{ rows: { id: string }[] }>;
}
/** Null-status legacy captures are deliberately excluded: backfill is a separate owner task. */
export async function sweepPendingCaptures(
  db: SweepDb,
  queue: Pick<Queue<ValidateRoomCaptureJob>, 'getJobs' | 'add'>,
  now = Date.now(),
): Promise<void> {
  const { rows } = await db.query(
    `SELECT id FROM rooms WHERE source = 'CAPTURE' AND capture_status = 'PENDING' AND deleted_at IS NULL`,
  );
  if (!rows.length) return;
  const fresh = await freshCaptureRoomIds(queue, now);
  for (const row of rows) {
    if (fresh.has(row.id)) continue;
    await queue.add(
      'validate-room-capture',
      { type: 'validate-room-capture', roomId: row.id },
      {
        ...ROOM_CAPTURE_JOB_OPTIONS,
        jobId: `room-capture-${row.id}-${randomUUID()}`,
      },
    );
  }
}

/** Shared by the PENDING sweep and owner backfill; active jobs expire after ten minutes. */
export async function freshCaptureRoomIds(
  queue: Pick<Queue<ValidateRoomCaptureJob>, 'getJobs'>,
  now = Date.now(),
): Promise<Set<string>> {
  const [queued, active] = await Promise.all([
    queue.getJobs(['wait', 'delayed', 'prioritized', 'waiting-children'], 0, -1),
    queue.getJobs(['active'], 0, -1),
  ]);
  return new Set([
    ...queued.map((job) => job.data.roomId),
    ...active.filter((job) => now - (job.processedOn ?? job.timestamp) < ROOM_CAPTURE_SWEEP_MS)
      .map((job) => job.data.roomId),
  ]);
}
