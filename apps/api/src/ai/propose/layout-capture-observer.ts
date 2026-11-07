import { LayoutRelationsSchema } from '@keyif/scene-engine';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LayoutCapture } from './pipeline';
import { serialiseLayoutInput, type SerialisedLayoutInput } from './layout-capture-serialise';

/**
 * AI-19 F (rev 2 item 11): env-gated layout-input capture for the dev/phone API (`AI_CAPTURE_LAYOUT_DIR`), so a phone run can be
 * re-solved offline at $0. Off by default; `validateEnv` refuses it in production, as a relative path and inside a git checkout;
 * never set in the infra templates. Writes the solver input of the proposal's kept solve (`observe.layout`) only: ids, numbers and
 * the strict-schema relations; no brief, no room or product names. Asynchronous and best-effort (a write error is reported to
 * `onError` and never reaches the proposal); file names are a timestamp and a hash of the operation id; the newest
 * `LAYOUT_CAPTURE_KEEP` files are kept.
 */
export const LAYOUT_CAPTURE_KEEP = 50;
export const LAYOUT_CAPTURE_PREFIX = 'layout-';

export interface LayoutCaptureRecord {
  kind: 'ai-layout-capture';
  version: 1;
  capturedAt: string;
  /** sha256 of the proposal's operation id (first 16 hex), so a receipt can be matched to its capture without storing the id. */
  operation: string;
  solveMs: number;
  /** The kept solve's input; `relations` is the strict-schema parse of the solver relations, or null when they did not parse. */
  input: SerialisedLayoutInput;
}

export interface LayoutCaptureObserver {
  layout(capture: LayoutCapture): void;
  /** Resolves when every write started so far has finished (tests and shutdown). */
  flush(): Promise<void>;
}

export function layoutCaptureRecord(capture: LayoutCapture, now: Date): LayoutCaptureRecord {
  const input = serialiseLayoutInput(capture.input);
  const parsed = LayoutRelationsSchema.safeParse(capture.input.relations);
  return {
    kind: 'ai-layout-capture',
    version: 1,
    capturedAt: now.toISOString(),
    operation: createHash('sha256').update(capture.operationId ?? randomUUID()).digest('hex').slice(0, 16),
    solveMs: capture.solveMs,
    input: { ...input, relations: parsed.success ? JSON.parse(JSON.stringify(parsed.data)) : null },
  };
}

export function createLayoutCaptureObserver(
  dir: string,
  options: { keep?: number; now?: () => Date; onError?: (error: unknown) => void } = {},
): LayoutCaptureObserver {
  const keep = options.keep ?? LAYOUT_CAPTURE_KEEP;
  const now = options.now ?? (() => new Date());
  let pending: Promise<void> = Promise.resolve();
  const write = async (record: LayoutCaptureRecord) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stamp = record.capturedAt.replace(/[-:.]/g, '');
    const name = `${LAYOUT_CAPTURE_PREFIX}${stamp}-${record.operation}.json`;
    const tmp = join(dir, `.${name}.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
    await rename(tmp, join(dir, name));
    const files = (await readdir(dir)).filter((f) => f.startsWith(LAYOUT_CAPTURE_PREFIX) && f.endsWith('.json')).sort();
    for (const old of files.slice(0, Math.max(0, files.length - keep))) await unlink(join(dir, old)).catch(() => undefined);
  };
  return {
    layout(capture) {
      let record: LayoutCaptureRecord;
      try {
        record = layoutCaptureRecord(capture, now());
      } catch (error) {
        options.onError?.(error);
        return;
      }
      pending = pending.then(() => write(record)).catch((error: unknown) => options.onError?.(error));
    },
    flush: () => pending,
  };
}
