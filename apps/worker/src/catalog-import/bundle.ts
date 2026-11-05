/**
 * CV2-05b-3 strict reader for `seed-export.tar` (the output of tools/catalog-cv2/export-cv2-05b.py).
 *
 * Hand-written on purpose (spec F9): no archive dependency to vet, and the accepted language is tiny.
 * Accepts only: regular-file ustar entries named `index.json` or `files/<64 hex>`, uid/gid/mtime 0, no
 * prefix, no link name, no PAX/GNU extension headers, no duplicate names, zero padding and a zero
 * trailer. Streams every member through sha256 (the 0.7 GB bundle is never buffered) and refuses
 * anything else with a stable code. Nothing here writes, deletes or touches the network.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { z } from 'zod';
import { parseStrictJson } from '@keyif/catalog-manifest';
import type { VerifiedSeedInputs } from '@keyif/catalog-manifest/seed-import';

export const TAR_NAME = 'seed-export.tar';
const BLOCK = 512;
export const INDEX_CAP = 8 * 1024 * 1024;
export const FILE_CAP = 64 * 1024 * 1024; // same cap as the export tool
export const TOTAL_CAP = 2 * 1024 * 1024 * 1024;
export const MEMBER_CAP = 20_000;
const CHUNK = 1024 * 1024;

export interface BundleMember {
  name: string;
  size: number;
  /** Offset of the first data byte. */
  offset: number;
  sha256: string;
}
export const BundleIndexSchema = z.strictObject({
  schema: z.literal('keyif.cv2-05b-export/1'),
  files: z.record(
    z.string().regex(/^[a-f0-9]{64}$/),
    z.strictObject({
      bytes: z.number().int().positive(),
      kind: z.enum(['glb', 'image']),
      format: z.string().min(1),
      refs: z.array(z.strictObject({ id: z.string(), role: z.string() })),
    }),
  ),
});
export type BundleIndex = z.infer<typeof BundleIndexSchema>;
export interface Bundle {
  path: string;
  /** sha256 over the raw tar bytes: what `seed-export.tar.sha256` records. */
  tarSha256: string;
  members: ReadonlyMap<string, BundleMember>;
  index: BundleIndex;
}

const fail = (code: string): never => {
  throw new Error(code);
};
const need = (ok: boolean, code: string) => {
  if (!ok) fail(code);
};

/** Octal field: digits then NUL/space padding only; base-256 and signs are refused. */
function octal(field: Buffer, code: string): number {
  const text = field.toString('latin1');
  const match = /^([0-7]+)[\0 ]*$/.exec(text);
  if (!match || match[1]!.length > 12) return fail(code);
  return parseInt(match[1]!, 8);
}
function zeroField(field: Buffer, code: string) {
  need(/^(0*)[\0 ]*$/.test(field.toString('latin1')) || field.every((b) => b === 0), code);
}
const isZero = (buf: Buffer) => buf.every((b) => b === 0);

function parseHeader(block: Buffer): { name: string; size: number } {
  const sum = (() => {
    let total = 0;
    for (let i = 0; i < BLOCK; i++) total += i >= 148 && i < 156 ? 0x20 : block[i]!;
    return total;
  })();
  need(octal(block.subarray(148, 156), 'bundle_header_checksum') === sum, 'bundle_header_checksum');
  const type = block[156]!;
  // '0' and NUL are regular files; x/g (PAX), L/K (GNU long names), links, devices, directories: refused.
  need(type === 0x30 || type === 0, 'bundle_entry_type');
  need(
    block.subarray(257, 263).toString('latin1') === 'ustar\0' &&
      block.subarray(263, 265).toString('latin1') === '00',
    'bundle_header_format',
  );
  need(isZero(block.subarray(157, 257)), 'bundle_link_name');
  need(isZero(block.subarray(345, 500)), 'bundle_prefix_forbidden');
  need(isZero(block.subarray(265, 329)), 'bundle_owner_names');
  zeroField(block.subarray(329, 337), 'bundle_device_fields');
  zeroField(block.subarray(337, 345), 'bundle_device_fields');
  need(octal(block.subarray(108, 116), 'bundle_owner') === 0, 'bundle_owner');
  need(octal(block.subarray(116, 124), 'bundle_owner') === 0, 'bundle_owner');
  need(octal(block.subarray(136, 148), 'bundle_mtime') === 0, 'bundle_mtime');
  const size = octal(block.subarray(124, 136), 'bundle_size');
  const raw = block.subarray(0, 100);
  const nul = raw.indexOf(0);
  const nameBytes = nul === -1 ? raw : raw.subarray(0, nul);
  need(nul === -1 || isZero(raw.subarray(nul)), 'bundle_entry_name');
  const name = nameBytes.toString('latin1');
  need(/^(index\.json|files\/[a-f0-9]{64})$/.test(name), 'bundle_entry_name');
  need(size <= (name === 'index.json' ? INDEX_CAP : FILE_CAP), 'bundle_member_too_large');
  return { name, size };
}

/**
 * Scans the whole archive once (headers, padding, trailer, every data byte through sha256) and returns
 * the member table. Member bytes are NOT kept; `readMember` re-reads and re-hashes on use.
 */
export async function openBundle(path: string): Promise<Bundle> {
  return openTar(path, BundleIndexSchema);
}
/**
 * The same strict scan with another `index.json` schema (the bulk shards carry `keyif.cv2-05f3-shard/1`): header rules, caps, padding, trailer and
 * the member hashes are identical, so every shard keeps the per-archive caps of the seed bundle.
 */
export async function openTar<I extends Pick<BundleIndex, 'files'>>(
  path: string,
  indexSchema: z.ZodType<I>,
): Promise<Omit<Bundle, 'index'> & { index: I }> {
  const info = await lstat(path);
  need(info.isFile() && !info.isSymbolicLink(), 'bundle_not_regular_file');
  need(info.size % BLOCK === 0 && info.size >= 3 * BLOCK, 'bundle_size_invalid');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    need(stat.isFile() && stat.size === info.size && stat.ino === info.ino, 'bundle_changed');
    const whole = createHash('sha256');
    let position = 0;
    const read = async (length: number, hashers: ReturnType<typeof createHash>[] = []) => {
      const buffer = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
        need(bytesRead > 0, 'bundle_truncated');
        done += bytesRead;
      }
      position += length;
      whole.update(buffer);
      for (const h of hashers) h.update(buffer);
      return buffer;
    };
    const members = new Map<string, BundleMember>();
    let total = 0;
    let indexRaw: Buffer | null = null;
    for (;;) {
      need(position + BLOCK <= info.size, 'bundle_truncated');
      const header = await read(BLOCK);
      if (isZero(header)) {
        // Trailer: a second zero block, then only zero padding to the end of the file.
        need(position + BLOCK <= info.size, 'bundle_truncated');
        need(isZero(await read(BLOCK)), 'bundle_trailer_invalid');
        while (position < info.size)
          need(isZero(await read(Math.min(CHUNK, info.size - position))), 'bundle_trailing_data');
        break;
      }
      const { name, size } = parseHeader(header);
      need(!members.has(name), 'bundle_duplicate_member');
      need(members.size < MEMBER_CAP, 'bundle_too_many_members');
      total += size;
      need(total <= TOTAL_CAP, 'bundle_total_too_large');
      const offset = position;
      const hash = createHash('sha256');
      let left = size;
      const chunks: Buffer[] = [];
      while (left > 0) {
        const chunk = await read(Math.min(CHUNK, left), [hash]);
        if (name === 'index.json') chunks.push(chunk);
        left -= chunk.length;
      }
      const padding = (BLOCK - (size % BLOCK)) % BLOCK;
      if (padding) need(isZero(await read(padding)), 'bundle_padding_invalid');
      const digest = hash.digest('hex');
      if (name === 'index.json') indexRaw = Buffer.concat(chunks);
      else need(name === `files/${digest}`, 'bundle_hash_mismatch');
      members.set(name, { name, size, offset, sha256: digest });
    }
    need(indexRaw !== null, 'bundle_index_missing');
    let index: I;
    try {
      index = indexSchema.parse(parseStrictJson(indexRaw!.toString('utf8')));
    } catch {
      return fail('bundle_index_invalid');
    }
    return { path, tarSha256: whole.digest('hex'), members, index };
  } finally {
    await handle.close();
  }
}

/** Reads one member by its sha256 and re-hashes it (the file may have changed since the scan). */
export async function readMember(
  bundle: Pick<Bundle, 'path' | 'members'>,
  sha: string,
): Promise<Buffer> {
  const member = bundle.members.get(`files/${sha}`);
  if (!member) return fail('bundle_file_missing');
  const handle: FileHandle = await open(bundle.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(member.size);
    let done = 0;
    while (done < member.size) {
      const { bytesRead } = await handle.read(
        buffer,
        done,
        member.size - done,
        member.offset + done,
      );
      need(bytesRead > 0, 'bundle_truncated');
      done += bytesRead;
    }
    need(createHash('sha256').update(buffer).digest('hex') === sha, 'bundle_hash_mismatch');
    return buffer;
  } finally {
    await handle.close();
  }
}

export interface RequiredFile {
  sha256: string;
  bytes: number;
  kind: 'glb' | 'image';
}
/** Every file the selected records name (mobile files still pending derivation are not in the bundle). */
export function requiredFiles(verified: VerifiedSeedInputs): Map<string, RequiredFile> {
  const required = new Map<string, RequiredFile>();
  const add = (sha256: string, bytes: number, kind: RequiredFile['kind']) => {
    const known = required.get(sha256);
    need(!known || (known.bytes === bytes && known.kind === kind), 'bundle_index_mismatch');
    required.set(sha256, { sha256, bytes, kind });
  };
  for (const { record } of verified.selected) {
    add(record.primary!.sha256, record.primary!.bytes, 'glb');
    if (record.mobile && !('derivation' in record.mobile))
      add(record.mobile.sha256, record.mobile.bytes, 'glb');
    for (const image of record.images) add(image.sha256, image.bytes, 'image');
  }
  return required;
}

/**
 * Checks the bundle against the verified manifests: exactly the required files (`bundle_file_missing`,
 * `bundle_file_extra`), sizes (`bundle_hash_mismatch`; the member hash was already bound to its name),
 * and an index that agrees. Returns the image format map for planning.
 */
export function verifyBundle(
  bundle: Bundle,
  verified: VerifiedSeedInputs,
): { imageFormats: Record<string, string>; files: number; bytes: number } {
  const required = requiredFiles(verified);
  const names = [...bundle.members.keys()].filter((n) => n !== 'index.json');
  for (const sha of required.keys())
    need(bundle.members.has(`files/${sha}`), 'bundle_file_missing');
  for (const name of names) need(required.has(name.slice('files/'.length)), 'bundle_file_extra');
  const indexed = Object.keys(bundle.index.files);
  need(indexed.length === required.size, 'bundle_index_mismatch');
  const imageFormats: Record<string, string> = {};
  let bytes = 0;
  for (const [sha, want] of required) {
    need(bundle.members.get(`files/${sha}`)!.size === want.bytes, 'bundle_hash_mismatch');
    const entry = Object.hasOwn(bundle.index.files, sha) ? bundle.index.files[sha] : undefined;
    need(
      !!entry && entry.bytes === want.bytes && entry.kind === want.kind,
      'bundle_index_mismatch',
    );
    if (want.kind === 'image') imageFormats[sha] = entry!.format;
    else need(entry!.format === 'glb', 'bundle_index_mismatch');
    bytes += want.bytes;
  }
  return { imageFormats, files: required.size, bytes };
}

/** `seed-export.tar.sha256` content: `<sha256>  seed-export.tar`. */
export function parseSidecar(text: string): string {
  const match = /^([a-f0-9]{64}) {2}seed-export\.tar\n?$/.exec(text);
  if (!match) return fail('bundle_sidecar_invalid');
  return match[1]!;
}
