import { LayoutRelationsSchema } from '@keyif/scene-engine';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { layoutCaptureDirError } from '../../config/layout-capture-dir';
import { captureSafe, type StageTrace, type ProposalTrace } from './proposal-trace';
import type { LayoutCapture } from './pipeline';
import { serialiseLayoutInput, type SerialisedLayoutInput } from './layout-capture-serialise';

/**
 * AI-19 F (rev 2 item 11): env-gated layout-input capture for the dev/phone API (`AI_CAPTURE_LAYOUT_DIR`), so a phone run can be
 * re-solved offline at $0. Off by default; `validateEnv` refuses it in production, as a relative path and inside a git checkout;
 * never set in the infra templates. Keeps the legacy solver-input file and an AI-28 per-proposal folder: structured raw
 * stage answers, permissions, kept solve, final scene/unplaced and hard checks. Display prose, images and secrets are redacted. Asynchronous and best-effort (a write error is reported to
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
  stage(capture: StageTrace): void;
  proposal(capture: ProposalTrace): void;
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
    input: captureSafe({ ...input, relations: parsed.success ? JSON.parse(JSON.stringify(parsed.data)) : null }) as SerialisedLayoutInput,
  };
}

export function createLayoutCaptureObserver(
  dir: string,
  options: { keep?: number; now?: () => Date; onError?: (error: unknown) => void } = {},
): LayoutCaptureObserver {
  if (!dir.trim()) throw new Error('A non-empty capture directory is required');
  const refusal = layoutCaptureDirError(dir, process.env.NODE_ENV ?? 'development');
  if (refusal) throw new Error(refusal);
  const keep = Math.max(1, options.keep ?? LAYOUT_CAPTURE_KEEP);
  const now = options.now ?? (() => new Date());
  let pending: Promise<void> = Promise.resolve();
  // Legacy layout-only observers keep their flat-file contract; proposal lifecycle enables the extended folder.
  const activeOperations = new Set<string>();
  const error = (e: unknown) => { try { options.onError?.(e); } catch { /* best effort */ } };
  const enqueue = (job: () => Promise<void>) => { pending = pending.then(job).catch(error); };
  const writeTrace = (operationId: string, name: string, value: unknown) => {
    // Redact and detach before queueing: image payloads never enter retained job state or hashes.
    const safe = captureSafe(value);
    const operation = createHash('sha256').update(operationId).digest('hex').slice(0, 16);
    const capturedAt = now().toISOString();
    enqueue(async () => {
      const folder = join(dir, `proposal-${operation}`);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const tmp = join(folder, `.${name}.${process.pid}.tmp`);
      await writeFile(tmp, JSON.stringify({ kind: 'ai-proposal-trace', version: 1, capturedAt, operation, redactions: ['display-prose', 'images', 'credentials', 'contact-details'], data: safe }), { mode: 0o600 });
      await rename(tmp, join(folder, name));
      const folders = (await readdir(dir)).filter((f) => /^proposal-[a-f0-9]{16}$/.test(f));
      // Insertion-order timestamps are stored in start.json; mtime avoids retaining an unbounded in-memory index.
      const { stat } = await import('node:fs/promises');
      const ordered = await Promise.all(folders.map(async (f) => ({ f, mtime: (await stat(join(dir, f))).mtimeMs })));
      ordered.sort((a, b) => b.mtime - a.mtime || a.f.localeCompare(b.f));
      for (const old of ordered.slice(keep)) await rm(join(dir, old.f), { recursive: true, force: true });
    });
  };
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
      } catch (captureError) {
        error(captureError);
        return;
      }
      enqueue(() => write(record));
      if (capture.operationId && activeOperations.has(capture.operationId)) writeTrace(capture.operationId, 'layout.json', { input: record.input, result: capture.result, solveMs: capture.solveMs });
    },
    stage(capture) {
      const { operationId, ...data } = capture;
      writeTrace(operationId, `stage-${String(capture.index).padStart(4, '0')}-${capture.feature}.json`, data);
    },
    proposal(capture) {
      if (capture.phase === 'start') activeOperations.add(capture.operationId);
      if (capture.phase === 'finish' || capture.phase === 'error') activeOperations.delete(capture.operationId);
      const { operationId, ...data } = capture;
      writeTrace(operationId, `${capture.phase}.json`, data);
    },
    flush: () => pending,
  };
}
