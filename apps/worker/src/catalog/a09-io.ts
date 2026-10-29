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
  parseA09Bundles,
  pathWithin,
  sha256,
  stableJson,
  WORKER_MOBILE_SOURCES,
  type A09AdditionsInput,
  type A09Aliases,
  type A09FinalBundle,
  type A09FinalFile,
  type A09Record,
  type A09SupplementInput,
  type BulkReviewedPins,
  type MergedA09Final,
  type ParsedA09Final,
} from '@keyif/catalog-manifest';
import { inspectionCode } from './errors.js';
import { normalizedPath, readUnderRoot } from './inspect.js';
import { Descriptor, type InspectionDescriptor } from './descriptor.js';

/** A's builder caps every read at 32 MiB; B uses the same bound. */
export const A09_READ_CAP = 32 * 1024 * 1024;
/**
 * CV2-05f1b: the additions bundle holds ~7,300 records of about 5 KB each (≈ 37 MB measured on the
 * synthetic golden record shape), above A's 32 MiB cap, so its own reads use this larger bound.
 */
export const A09_ADDITIONS_READ_CAP = 256 * 1024 * 1024;
/** Read bound for run-1's report and the inspector facts of the bulk run (both exceed 32 MiB at scale). */
export const A09_LARGE_READ_CAP = A09_ADDITIONS_READ_CAP;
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
  /** CV2-05a7b: the supplement bundle and the committed base expectations (root-relative). */
  supplement?: A09SupplementOptions;
  /** CV2-05f1b: the bulk additions bundle (profile `bulk-abo-1`) and its pinned side file. */
  additions?: A09AdditionsOptions;
}
export interface A09AdditionsOptions {
  finalDir: string;
  manifestSha256: string;
  completedSha256: string;
  /** Root-relative path of `sibling_of_seeded.json`. */
  siblingOfSeeded: string;
  /** Tests inject synthetic pins; the CLI never passes this (defaults to `BULK_REVIEWED_PINS`). */
  pins?: BulkReviewedPins;
}
export interface A09SupplementOptions {
  finalDir: string;
  manifestSha256: string;
  completedSha256: string;
  expectations: string;
}
export interface A09VerifyResult {
  parsed: MergedA09Final;
  bundle: A09FinalBundle;
  supplement?: A09SupplementInput;
  additions?: A09AdditionsInput;
  verification: Map<string, { sha256: string } | { error: string }>;
  rows: { path: string; expected: string; actual?: string; error?: string }[];
}

/** Reads one bound directory: exactly A's six files plus COMPLETED.json, nothing unbound. */
async function readBundleDir(
  root: string,
  dir: string,
  manifestSha256: string,
  completedSha256: string,
  readCap: number = A09_READ_CAP,
): Promise<A09FinalBundle> {
  const entries = await listUnderRoot(root, dir);
  if (stableJson(entries) !== stableJson([...A09_FINAL_FILES, COMPLETED].sort(byteCompare)))
    throw new Error('a09_unbound_file');
  const read = (name: string) => readUnderRoot(root, `${dir}/${name}`, { hardReadCap: readCap });
  const files = {} as Record<A09FinalFile, Uint8Array>;
  for (const name of A09_FINAL_FILES) files[name] = await read(name);
  return { completed: await read(COMPLETED), completedSha256, files, manifestSha256 };
}

/**
 * K9 read-only step: reads the bound final directory (and the CV2-05a7 supplement directory with its
 * committed expectations, when given), parses each bundle with both reviewed pins and merges them.
 * Opens nothing outside those directories and the expectations file.
 */
export async function parseA09FinalDir(options: Omit<A09VerifyOptions, 'aliases'>): Promise<{
  parsed: MergedA09Final;
  bundle: A09FinalBundle;
  supplement?: A09SupplementInput;
  additions?: A09AdditionsInput;
  finalDirs: string[];
}> {
  const finalDir = normalizedPath(options.root, options.finalDir);
  const bundle = await readBundleDir(
    options.root,
    finalDir,
    options.manifestSha256,
    options.completedSha256,
  );
  const finalDirs = [finalDir];
  let supplement: A09SupplementInput | undefined;
  if (options.supplement) {
    const supplementDir = normalizedPath(options.root, options.supplement.finalDir);
    if (pathWithin(supplementDir, finalDir) || pathWithin(finalDir, supplementDir))
      throw new Error('a09_supplement_dir_overlap');
    supplement = {
      bundle: await readBundleDir(
        options.root,
        supplementDir,
        options.supplement.manifestSha256,
        options.supplement.completedSha256,
      ),
      expectations: await readUnderRoot(
        options.root,
        normalizedPath(options.root, options.supplement.expectations),
        { hardReadCap: 1024 * 1024 },
      ),
    };
    finalDirs.push(supplementDir);
  }
  let additions: A09AdditionsInput | undefined;
  if (options.additions) {
    const additionsDir = normalizedPath(options.root, options.additions.finalDir);
    if (finalDirs.some((dir) => pathWithin(additionsDir, dir) || pathWithin(dir, additionsDir)))
      throw new Error('a09_additions_dir_overlap');
    additions = {
      bundle: await readBundleDir(
        options.root,
        additionsDir,
        options.additions.manifestSha256,
        options.additions.completedSha256,
        A09_ADDITIONS_READ_CAP,
      ),
      siblingOfSeeded: await readUnderRoot(
        options.root,
        normalizedPath(options.root, options.additions.siblingOfSeeded),
        { hardReadCap: 4 * 1024 * 1024 },
      ),
      ...(options.additions.pins ? { pins: options.additions.pins } : {}),
    };
    finalDirs.push(additionsDir);
  }
  return {
    parsed: parseA09Bundles(bundle, supplement, additions),
    bundle,
    ...(supplement ? { supplement } : {}),
    ...(additions ? { additions } : {}),
    finalDirs,
  };
}

/**
 * Reads the bound final directory (no unbound files allowed), validates it structurally, then
 * re-hashes every distinct record reference. Structural problems throw; per-file problems are
 * returned so the adapter blocks only the affected records.
 */
export async function verifyA09Final(options: A09VerifyOptions): Promise<A09VerifyResult> {
  const { parsed, bundle, supplement, additions, finalDirs } = await parseA09FinalDir(options);
  const verification = new Map<string, { sha256: string } | { error: string }>();
  const rows: A09VerifyResult['rows'] = [];
  const refs = [...a09ExpectedRefs(parsed.records)];
  // S7: no input reference may resolve into a bound output directory (final-v1 or supplement).
  for (const [, ref] of refs)
    if (finalDirs.some((dir) => pathWithin(a09InspectorPath(ref, options.aliases), dir)))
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
  return {
    parsed,
    bundle,
    ...(supplement ? { supplement } : {}),
    ...(additions ? { additions } : {}),
    verification,
    rows,
  };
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

const additionsSummary = (info: NonNullable<MergedA09Final['additions']>) => ({
  manifestSha256: info.manifestSha256,
  completedSha256: info.completedSha256,
  policySha256: info.policySha256,
  candidatesSha256: info.candidatesSha256,
  count: info.count,
  statuses: info.statuses,
  siblingsOfSeeded: info.siblingModelIds.length,
});
export const verificationReport = (result: A09VerifyResult) =>
  stableJson({
    schema: 'keyif.a09-verification/1',
    manifestSha256: result.parsed.hashes.files['final-manifest-v1.jsonl'],
    completedSha256: result.parsed.hashes.completed,
    finalFiles: result.parsed.hashes.files,
    supplement: result.parsed.supplement,
    ...(result.parsed.additions ? { additions: additionsSummary(result.parsed.additions) } : {}),
    references: result.rows,
    failed: result.rows.filter((row) => row.error).map((row) => row.path),
  });
export { a09RefKey };
