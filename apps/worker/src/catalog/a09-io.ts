/**
 * CV2-05a5 C8: fail-closed I/O for A's final manifest. COMPLETED.json and every referenced file are
 * re-hashed under explicitly aliased roots; A's digests are expectations, never facts.
 */
import { lstat, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  A09_FINAL_FILES,
  A09_MISSING_PREFIX,
  a09ExpectedRefs,
  a09InspectorPath,
  a09RefKey,
  byteCompare,
  mapA09Status,
  parseA09Final,
  pathWithin,
  sha256,
  stableJson,
  WORKER_MOBILE_SOURCES,
  type A09Aliases,
  type A09FinalBundle,
  type A09FinalFile,
  type A09Record,
  type ParsedA09Final,
} from '@keyif/catalog-manifest';
import { inspectionCode } from './errors.js';
import { normalizedPath, readUnderRoot } from './inspect.js';
import { Descriptor, type InspectionDescriptor } from './descriptor.js';

/** A's builder caps every read at 32 MiB; B uses the same bound. */
export const A09_READ_CAP = 32 * 1024 * 1024;
const COMPLETED = 'COMPLETED.json';

/** Lists a directory beneath the root without following any symlink component. */
async function listUnderRoot(root: string, path: string): Promise<string[]> {
  let cursor = await realpath(root);
  for (const part of path.split('/')) {
    cursor = resolve(cursor, part);
    const stat = await lstat(cursor);
    if (stat.isSymbolicLink()) throw new Error('symlink_not_allowed');
    if (!stat.isDirectory()) throw new Error('invalid_directory');
  }
  return (await readdir(cursor)).sort(byteCompare);
}

export interface A09VerifyOptions {
  root: string;
  /** Root-relative directory holding COMPLETED.json and the files it binds. */
  finalDir: string;
  aliases: A09Aliases;
  /** Reviewed literal digest of final-manifest-v1.jsonl. */
  manifestSha256: string;
  /** Reviewed literal digest of COMPLETED.json (S1). */
  completedSha256: string;
}
export interface A09VerifyResult {
  parsed: ParsedA09Final;
  bundle: A09FinalBundle;
  verification: Map<string, { sha256: string } | { error: string }>;
  rows: { path: string; expected: string; actual?: string; error?: string }[];
}

/**
 * K9 read-only step: reads the bound final directory (no unbound files) and runs the structural
 * `parseA09Final` with both reviewed pins. Opens nothing outside the final directory.
 */
export async function parseA09FinalDir(
  options: Omit<A09VerifyOptions, 'aliases'>,
): Promise<{ parsed: ParsedA09Final; bundle: A09FinalBundle; finalDir: string }> {
  const finalDir = normalizedPath(options.root, options.finalDir);
  const entries = await listUnderRoot(options.root, finalDir);
  if (stableJson(entries) !== stableJson([...A09_FINAL_FILES, COMPLETED].sort(byteCompare)))
    throw new Error('a09_unbound_file');
  const read = (name: string) =>
    readUnderRoot(options.root, `${finalDir}/${name}`, { hardReadCap: A09_READ_CAP });
  const files = {} as Record<A09FinalFile, Uint8Array>;
  for (const name of A09_FINAL_FILES) files[name] = await read(name);
  const bundle: A09FinalBundle = {
    completed: await read(COMPLETED),
    completedSha256: options.completedSha256,
    files,
    manifestSha256: options.manifestSha256,
  };
  return { parsed: parseA09Final(bundle), bundle, finalDir };
}

/**
 * Reads the bound final directory (no unbound files allowed), validates it structurally, then
 * re-hashes every distinct record reference. Structural problems throw; per-file problems are
 * returned so the adapter blocks only the affected records.
 */
export async function verifyA09Final(options: A09VerifyOptions): Promise<A09VerifyResult> {
  const { parsed, bundle, finalDir } = await parseA09FinalDir(options);
  const verification = new Map<string, { sha256: string } | { error: string }>();
  const rows: A09VerifyResult['rows'] = [];
  const refs = [...a09ExpectedRefs(parsed.records)];
  // S7: no input reference may resolve into A's bound output directory.
  for (const [, ref] of refs)
    if (pathWithin(a09InspectorPath(ref, options.aliases), finalDir))
      throw new Error('a09_ref_in_final_dir');
  for (const [key, ref] of refs) {
    try {
      const bytes = await readUnderRoot(options.root, a09InspectorPath(ref, options.aliases), {
        hardReadCap: A09_READ_CAP,
      });
      const actual = sha256(bytes);
      if (actual === ref.sha256) {
        verification.set(key, { sha256: actual });
        rows.push({ path: key, expected: ref.sha256, actual });
      } else {
        verification.set(key, { error: 'hash_mismatch' });
        rows.push({ path: key, expected: ref.sha256, actual, error: 'hash_mismatch' });
      }
    } catch (error) {
      const code = inspectionCode(error);
      verification.set(key, { error: code });
      rows.push({ path: key, expected: ref.sha256, error: code });
    }
  }
  return { parsed, bundle, verification, rows };
}

/**
 * Reads one of A's pinned inputs (INPUTS.json, by kind) through its alias; the digest must match.
 * Returns the bytes and a manifest artifact named `<root>:<path>`.
 */
export async function readA09Input(
  root: string,
  parsed: ParsedA09Final,
  aliases: A09Aliases,
  kind: string,
): Promise<{ bytes: Uint8Array; artifact: { path: string; sha256: string; kind: 'source_list' } }> {
  const pins = parsed.inputs.filter((input) => input.kind === kind);
  const pin = pins[0];
  if (pins.length !== 1 || !pin || pin.root === 'output') throw new Error('a09_input_pin_missing');
  const bytes = await readUnderRoot(
    root,
    a09InspectorPath({ root: pin.root, path: pin.path }, aliases),
    { hardReadCap: A09_READ_CAP },
  );
  if (sha256(bytes) !== pin.sha256) throw new Error('hash_mismatch');
  return { bytes, artifact: { path: a09RefKey(pin), sha256: pin.sha256, kind: 'source_list' } };
}
/** The digest A pinned for an input kind, for comparison with B's own copy. */
export function a09InputSha256(parsed: ParsedA09Final, kind: string): string | undefined {
  const pins = parsed.inputs.filter((input) => input.kind === kind);
  return pins.length === 1 ? pins[0]!.sha256 : undefined;
}

/**
 * Inspector descriptors: aliased paths for B's own measurement. A missing primary/mobile gets an
 * explicit reserved path so it is reported as missing (never substituted); fixtures/SAM with A's
 * derivable reason defer the mobile to the worker (C4).
 */
export function a09Descriptors(records: A09Record[], aliases: A09Aliases): InspectionDescriptor[] {
  return records.map((r) => {
    const missing = (role: string) => `${A09_MISSING_PREFIX}/${r.sourceId}/${role}.glb`;
    const derivable =
      r.mobileMissingReason === 'BOUNDS_DRIFT' ||
      r.mobileMissingReason === 'MOBILE_DERIVATIVE_FAILED';
    return Descriptor.parse({
      source: r.source,
      modelId: r.modelId,
      status: mapA09Status(r).status,
      metadata: {},
      primary: { path: r.primary ? a09InspectorPath(r.primary, aliases) : missing('primary') },
      mobile: r.mobile
        ? { path: a09InspectorPath(r.mobile, aliases) }
        : derivable && WORKER_MOBILE_SOURCES.includes(r.source)
          ? { derivation: 'worker', reason: r.mobileMissingReason }
          : { path: missing('mobile') },
      images: r.images.map((image) => ({
        path: a09InspectorPath(image, aliases),
        role: image.role,
        licence: image.licence,
      })),
    });
  });
}

export const verificationReport = (result: A09VerifyResult) =>
  stableJson({
    schema: 'keyif.a09-verification/1',
    manifestSha256: result.parsed.hashes.files['final-manifest-v1.jsonl'],
    completedSha256: result.parsed.hashes.completed,
    finalFiles: result.parsed.hashes.files,
    references: result.rows,
    failed: result.rows.filter((row) => row.error).map((row) => row.path),
  });
export { a09RefKey };
