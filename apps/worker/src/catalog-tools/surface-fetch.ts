/**
 * CV2-16b1b §3.1 (+ §2 selection rule 6): allow-listed fetch of CC0 surface textures from ambientCG and Poly Haven.
 * The pinned selection file is the only input: every URL is built from an accepted id, nothing is listed or crawled.
 * ambientCG: one metadata call + one 2K zip per id, ≥2 s between items. Poly Haven: one item per run, ≥10 s between
 * any two requests. Each item lands in its own new empty directory with a `receipt.json`; downloads are data only.
 * All I/O goes through injected `fetch`/`sleep`/`now` so the tests run offline.
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { stableJson } from '@keyif/catalog-manifest';
import { cv216Sources } from '@keyif/catalog-manifest/cv216-overlays';
import { z } from 'zod';
import { ensurePrivateDir, readRegular, writeNewFile } from '../catalog-import/fsutil.js';

export const USER_AGENT = 'Renoda-catalog-fetch/1.0 (+https://renoda.app/credits)';
export const AMBIENTCG_ITEM_GAP_MS = 2_000;
export const POLYHAVEN_REQUEST_GAP_MS = 10_000;
const JSON_CAP = 8 * 1024 * 1024;
/** Security review L2: the 2K zips are well below this; anything larger is refused while streaming. */
const ZIP_CAP = 128 * 1024 * 1024;
const MAP_CAP = 128 * 1024 * 1024;

export type SurfaceSource = 'ambientcg' | 'polyhaven';
const KEY = /^[a-z0-9-]{1,64}$/;
const UPSTREAM_ID: Record<SurfaceSource, RegExp> = {
  ambientcg: /^[A-Za-z0-9]{1,64}$/,
  polyhaven: /^[a-z0-9_]{1,64}$/,
};

// ---------- selection ----------
const VariantSchema = z.object({
  key: z.string().regex(KEY),
  kind: z.enum(['upstream', 'recolour']),
  upstreamId: z.string().optional(),
});
/** Only the fields the fetch needs; other selection fields are ignored here (checked by the selection test). */
export const FetchItemSchema = z
  .object({
    key: z.string().regex(KEY),
    source: z.enum(['ambientcg', 'polyhaven']),
    upstreamId: z.string(),
    variants: z.array(VariantSchema).optional(),
    review: z.object({ by: z.string(), verdict: z.enum(['accept', 'reject']), note: z.string() }),
  })
  .superRefine((item, ctx) => {
    const re = UPSTREAM_ID[item.source];
    if (!re.test(item.upstreamId)) ctx.addIssue({ code: 'custom', message: 'upstream_id_invalid' });
    for (const v of item.variants ?? []) {
      if (v.kind === 'upstream' && !(v.upstreamId !== undefined && re.test(v.upstreamId)))
        ctx.addIssue({ code: 'custom', message: 'variant_upstream_id_invalid' });
    }
  });
export const FetchSelectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  wave: z.literal('w1b'),
  revision: z.string().min(1),
  note: z.string(),
  items: z.array(FetchItemSchema),
});
export type FetchSelection = z.infer<typeof FetchSelectionSchema>;
export interface AllowEntry {
  key: string;
  upstreamId: string;
  variantOf?: string;
}

/** Accepted items of `source` (and their upstream variants), in file order. Duplicate keys or ids are refused. */
export function allowList(selection: unknown, source: SurfaceSource): AllowEntry[] {
  const parsed = FetchSelectionSchema.parse(selection);
  const out: AllowEntry[] = [];
  for (const item of parsed.items) {
    if (item.source !== source || item.review.verdict !== 'accept') continue;
    out.push({ key: item.key, upstreamId: item.upstreamId });
    for (const v of item.variants ?? [])
      if (v.kind === 'upstream')
        out.push({ key: v.key, upstreamId: v.upstreamId!, variantOf: item.key });
  }
  const keys = new Set(out.map((e) => e.key));
  const ids = new Set(out.map((e) => e.upstreamId));
  if (keys.size !== out.length || ids.size !== out.length) throw new Error('allow_list_duplicate');
  return out;
}

// ---------- URLs and upstream JSON ----------
function hostAllowed(url: string, hosts: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  return hosts.some((h) =>
    h.startsWith('.') ? u.hostname.endsWith(h) || u.hostname === h.slice(1) : u.hostname === h,
  );
}
const AMBIENT_HOSTS = ['.ambientcg.com'];
/**
 * Step 0 (2026-11-03): `https://ambientcg.com/get?file=<id>_2K-PNG.zip` answers 302 to ambientCG's own download CDN
 * `acg-download.struffelproductions.com` (Struffel Productions runs ambientCG). The zip request (and only it) may follow a redirect there;
 * the metadata call and the download link itself stay on ambientcg.com.
 */
export const AMBIENT_ZIP_HOSTS = [...AMBIENT_HOSTS, 'acg-download.struffelproductions.com'];
const POLYHAVEN_HOSTS = ['dl.polyhaven.org', '.polyhaven.com'];

export const ambientMetaUrl = (id: string) =>
  `https://ambientcg.com/api/v2/full_json?id=${encodeURIComponent(id)}&include=downloadData,dimensionsData,tagData`;
export const polyhavenInfoUrl = (id: string) =>
  `https://api.polyhaven.com/info/${encodeURIComponent(id)}`;
export const polyhavenFilesUrl = (id: string) =>
  `https://api.polyhaven.com/files/${encodeURIComponent(id)}`;
export const assetPageUrl = (source: SurfaceSource, id: string) =>
  source === 'ambientcg' ? `https://ambientcg.com/view?id=${id}` : `https://polyhaven.com/a/${id}`;

const rec = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function ambientAsset(meta: unknown): Record<string, unknown> {
  const list = rec(meta)?.foundAssets;
  const asset = Array.isArray(list) ? rec(list[0]) : undefined;
  if (!asset) throw new Error('ambientcg_meta_no_asset');
  return asset;
}

/** The `2K-PNG` zip (else `2K-JPG`) link from ambientCG v2 metadata; refuses hosts outside ambientcg.com. */
export function pickAmbientDownload(meta: unknown): {
  attribute: '2K-PNG' | '2K-JPG';
  url: string;
} {
  const asset = ambientAsset(meta);
  const downloads = rec(
    rec(rec(rec(asset.downloadFolders)?.default)?.downloadFiletypeCategories)?.zip,
  )?.downloads;
  if (!Array.isArray(downloads)) throw new Error('ambientcg_meta_no_downloads');
  for (const attribute of ['2K-PNG', '2K-JPG'] as const) {
    const hit = downloads.map(rec).find((d) => d?.attribute === attribute);
    if (!hit) continue;
    const raw = typeof hit.fullDownloadPath === 'string' ? hit.fullDownloadPath : hit.downloadLink;
    if (typeof raw !== 'string' || raw.length === 0)
      throw new Error('ambientcg_download_link_missing');
    const url = new URL(raw, 'https://ambientcg.com/').href;
    if (!hostAllowed(url, AMBIENT_HOSTS)) throw new Error('ambientcg_download_host_refused');
    return { attribute, url };
  }
  throw new Error('ambientcg_no_2k_zip');
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
};
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
export type PhysicalSize = { x: number; y: number; unit: 'm'; evidence: 'stated' } | null;

/** ambientCG `dimensionX/Y` (cm), on the asset or under `dimensionsData`; null when not stated. */
export function ambientPhysicalSize(meta: unknown): PhysicalSize {
  const asset = ambientAsset(meta);
  for (const src of [asset, rec(asset.dimensionsData)]) {
    const x = positive(src?.dimensionX);
    const y = positive(src?.dimensionY);
    if (x !== null && y !== null)
      return { x: round6(x / 100), y: round6(y / 100), unit: 'm', evidence: 'stated' };
  }
  return null;
}

/** Poly Haven `dimensions` (mm, [x, y] or [x, y, z]); null when not stated. */
export function polyhavenPhysicalSize(info: unknown): PhysicalSize {
  const dims = rec(info)?.dimensions;
  if (!Array.isArray(dims) || dims.length < 2) return null;
  const x = positive(dims[0]);
  const y = positive(dims[1]);
  return x !== null && y !== null
    ? { x: round6(x / 1000), y: round6(y / 1000), unit: 'm', evidence: 'stated' }
    : null;
}

export function polyhavenAuthors(info: unknown): string[] {
  const a = rec(info)?.authors;
  const names = Array.isArray(a) ? a : a && typeof a === 'object' ? Object.keys(a) : [];
  return names.filter((n): n is string => typeof n === 'string' && n.length > 0).sort();
}

const PH_MAPS = [
  { map: 'Diffuse', suffix: 'diff', required: true },
  { map: 'nor_gl', suffix: 'nor_gl', required: true },
  { map: 'Rough', suffix: 'rough', required: true },
  { map: 'AO', suffix: 'ao', required: false },
] as const;
export interface PolyhavenFile {
  map: (typeof PH_MAPS)[number]['map'];
  suffix: string;
  ext: 'png' | 'jpg';
  url: string;
  md5: string | null;
}

/** The 2k Diffuse, nor_gl (never nor_dx), Rough and optional AO maps, png preferred over jpg. */
export function pickPolyhavenFiles(filesJson: unknown): PolyhavenFile[] {
  const root = rec(filesJson);
  if (!root) throw new Error('polyhaven_files_invalid');
  const out: PolyhavenFile[] = [];
  for (const { map, suffix, required } of PH_MAPS) {
    const res = rec(rec(root[map])?.['2k']);
    const ext = (['png', 'jpg'] as const).find((e) => typeof rec(res?.[e])?.url === 'string');
    if (!ext) {
      if (required) throw new Error(`polyhaven_map_missing:${map}`);
      continue;
    }
    const entry = rec(res![ext])!;
    const url = entry.url as string;
    if (!hostAllowed(url, POLYHAVEN_HOSTS)) throw new Error('polyhaven_download_host_refused');
    const md5 =
      typeof entry.md5 === 'string' && /^[0-9a-f]{32}$/.test(entry.md5) ? entry.md5 : null;
    out.push({ map, suffix, ext, url, md5 });
  }
  return out;
}

// ---------- images ----------
/** Pixel size from a PNG IHDR or a JPEG SOF marker; null for anything else. */
export function imageSize(bytes: Uint8Array): { w: number; h: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    b.length >= 24 &&
    b.readUInt32BE(0) === 0x89504e47 &&
    b.readUInt32BE(4) === 0x0d0a1a0a &&
    b.toString('latin1', 12, 16) === 'IHDR'
  )
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) return null;
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  return null;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export interface FileRecord {
  name: string;
  sha256: string;
  bytes: number;
  px: { w: number; h: number } | null;
}
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg']);
/** Security review L3: no fetched image may exceed this many pixels on a side (derive also decodes with this limit). */
export const MAX_IMAGE_PX = 8192;
/** The facts of one fetched file; an image without a readable header or above `MAX_IMAGE_PX` is refused before anything is written. */
const fileRecord = (name: string, data: Uint8Array): FileRecord => {
  const px = IMAGE_EXT.has(extOf(name)) ? imageSize(data) : null;
  if (IMAGE_EXT.has(extOf(name))) {
    if (!px) throw new Error('image_header_unreadable');
    if (px.w > MAX_IMAGE_PX || px.h > MAX_IMAGE_PX) throw new Error('image_too_large');
  }
  return { name, sha256: sha256(data), bytes: data.byteLength, px };
};

// ---------- safe ZIP ----------
const ZIP_MAX_ENTRIES = 64;
const ZIP_MAX_TOTAL = 128 * 1024 * 1024;
/**
 * Present in the zip but never extracted (listed as `skipped`) unless also in `ZIP_KEEP_EXT`. Step 0 (2026-11-03): the live ambientCG
 * 2K-PNG zips also carry `.usdc`, `.blend` and `.tres` (USD, Blender, Godot material files); they are skipped, never written or opened.
 */
const ZIP_ALLOWED_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  'tif',
  'tiff',
  'exr',
  'usda',
  'usdc',
  'blend',
  'tres',
  'mtlx',
  'txt',
  'json',
  'md',
  'html',
]);
const ZIP_KEEP_EXT = new Set(['png', 'jpg', 'jpeg', 'txt', 'json', 'md']);
const RESERVED = new Set(['receipt.json', 'upstream-meta.json']);
const extOf = (name: string) => {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function checkZipName(name: string): void {
  if (name.length === 0 || name.length > 255 || /[^\x20-\x7e]/.test(name))
    throw new Error('zip_name_invalid');
  if (name.includes('\\')) throw new Error('zip_backslash');
  if (name.startsWith('/')) throw new Error('zip_absolute_path');
  if (/^[A-Za-z]:/.test(name)) throw new Error('zip_drive_letter');
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((p) => p === '..')) throw new Error('zip_traversal');
  if (parts.some((p) => p === '' || p === '.')) throw new Error('zip_name_invalid');
}

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compSize: number;
  size: number;
  offset: number;
}

/** Parses and validates the whole central directory (no I/O). Throws on the first refusal. */
export function parseZipSafe(zip: Uint8Array): ZipEntry[] {
  const b = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('zip_no_eocd');
  if (eocd >= 20 && b.readUInt32LE(eocd - 20) === 0x07064b50) throw new Error('zip_zip64');
  const disk = b.readUInt16LE(eocd + 4);
  const cdDisk = b.readUInt16LE(eocd + 6);
  const onDisk = b.readUInt16LE(eocd + 8);
  const count = b.readUInt16LE(eocd + 10);
  const cdSize = b.readUInt32LE(eocd + 12);
  const cdOffset = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw new Error('zip_zip64');
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw new Error('zip_multi_disk');
  if (count > ZIP_MAX_ENTRIES) throw new Error('zip_too_many_entries');
  if (cdOffset + cdSize > eocd) throw new Error('zip_corrupt');
  const entries: ZipEntry[] = [];
  const dirs: string[] = [];
  const names = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || b.readUInt32LE(p) !== 0x02014b50) throw new Error('zip_corrupt');
    const flags = b.readUInt16LE(p + 8);
    const method = b.readUInt16LE(p + 10);
    const crc = b.readUInt32LE(p + 16);
    const compSize = b.readUInt32LE(p + 20);
    const size = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const diskStart = b.readUInt16LE(p + 34);
    const extAttr = b.readUInt32LE(p + 38);
    const offset = b.readUInt32LE(p + 42);
    if (p + 46 + nameLen > eocd) throw new Error('zip_corrupt');
    const name = b.toString('latin1', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    checkZipName(name);
    if (flags & 0x41) throw new Error('zip_encrypted');
    if (compSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff)
      throw new Error('zip_zip64');
    if (diskStart !== 0) throw new Error('zip_multi_disk');
    if (((extAttr >>> 16) & 0o170000) === 0o120000) throw new Error('zip_symlink');
    if (names.has(name.toLowerCase())) throw new Error('zip_duplicate_name');
    names.add(name.toLowerCase());
    if (name.endsWith('/')) {
      dirs.push(name);
      continue;
    }
    if (method !== 0 && method !== 8) throw new Error('zip_method_unsupported');
    const ext = extOf(name);
    if (ext === 'sbsar') throw new Error('zip_sbsar');
    if (!ZIP_ALLOWED_EXT.has(ext)) throw new Error('zip_disallowed_extension');
    if (/atlas/i.test(name)) throw new Error('zip_atlas');
    if (RESERVED.has(name)) throw new Error('zip_reserved_name');
    total += size;
    if (total > ZIP_MAX_TOTAL) throw new Error('zip_too_large');
    entries.push({ name, method, crc, compSize, size, offset });
  }
  // Directory entries are accepted only when a file entry lies under them (implied anyway).
  for (const d of dirs)
    if (!entries.some((e) => e.name.startsWith(d))) throw new Error('zip_directory_entry');
  return entries;
}

function readZipEntry(b: Buffer, e: ZipEntry): Buffer {
  if (e.offset + 30 > b.length || b.readUInt32LE(e.offset) !== 0x04034b50)
    throw new Error('zip_corrupt');
  const nameLen = b.readUInt16LE(e.offset + 26);
  const extraLen = b.readUInt16LE(e.offset + 28);
  if (b.toString('latin1', e.offset + 30, e.offset + 30 + nameLen) !== e.name)
    throw new Error('zip_local_name_mismatch');
  const start = e.offset + 30 + nameLen + extraLen;
  if (start + e.compSize > b.length) throw new Error('zip_corrupt');
  const raw = b.subarray(start, start + e.compSize);
  const data =
    e.method === 0
      ? Buffer.from(raw)
      : inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) });
  if (data.length !== e.size || crc32(data) !== e.crc) throw new Error('zip_crc_mismatch');
  return data;
}

/** A normal map in DirectX convention: never kept (three.js expects OpenGL +Y). */
const isNormalDx = (name: string) => /normaldx/i.test(name);

/**
 * Validates the whole archive first, then writes only images and licence/metadata text into `destDir`
 * (new private files; nothing is overwritten or executed). Other allowed files and `*NormalDX*` are listed as skipped.
 */
export async function extractZipSafe(
  zipBytes: Uint8Array,
  destDir: string,
): Promise<{ files: FileRecord[]; skipped: string[] }> {
  const { keep, skipped, files } = planZip(zipBytes);
  for (const k of keep) {
    const target = join(destDir, k.name);
    if (k.name.includes('/')) await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeNewFile(target, k.data);
  }
  return { files, skipped: skipped.sort() };
}

/**
 * The pure pre-pass of `extractZipSafe`: the archive structure (`parseZipSafe`), the inflated kept files and their facts. An oversized or
 * unreadable image refuses the whole archive here, so the caller can run it before creating the item directory.
 */
export function planZip(zipBytes: Uint8Array) {
  const entries = parseZipSafe(zipBytes);
  const b = Buffer.from(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const keep: { name: string; data: Buffer }[] = [];
  const skipped: string[] = [];
  for (const e of entries) {
    if (!ZIP_KEEP_EXT.has(extOf(e.name)) || isNormalDx(e.name)) skipped.push(e.name);
    else keep.push({ name: e.name, data: readZipEntry(b, e) });
  }
  const files: FileRecord[] = keep.map((k) => fileRecord(k.name, k.data));
  return { keep, skipped: skipped.sort(), files };
}

// ---------- receipt ----------
export interface ReceiptInput {
  source: SurfaceSource;
  entry: AllowEntry;
  fetchedAt: string;
  zipSha256: string | null;
  files: FileRecord[];
  skipped: string[];
  termsUrl: string;
  termsPageSha256: string;
  physicalSize: PhysicalSize;
  upstreamMetaSha256: string;
  authors?: string[];
  /**
   * Security review L4: what could be verified upstream. ambientCG: whether the metadata named the asset id we asked for; Poly Haven: the
   * files whose md5 the files JSON did not give (unverified). The prepare report surfaces any gap.
   */
  integrity: { assetIdChecked: boolean } | { md5Unverified: string[] };
}
export function buildReceipt(i: ReceiptInput): Record<string, unknown> {
  return {
    source: i.source,
    upstreamId: i.entry.upstreamId,
    key: i.entry.key,
    url: assetPageUrl(i.source, i.entry.upstreamId),
    fetchedAt: i.fetchedAt,
    zipSha256: i.zipSha256,
    files: [...i.files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    skipped: [...i.skipped].sort(),
    licence: 'CC0-1.0',
    termsUrl: i.termsUrl,
    termsPageSha256: i.termsPageSha256,
    physicalSize: i.physicalSize,
    upstreamMeta: { file: 'upstream-meta.json', sha256: i.upstreamMetaSha256 },
    ...(i.authors ? { authors: i.authors } : {}),
    ...(i.entry.variantOf ? { variantOf: i.entry.variantOf } : {}),
    integrity: i.integrity,
  };
}

// ---------- I/O ----------
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'manual' },
) => Promise<Response>;
export interface FetchDeps {
  fetch: FetchLike;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

function sourceTermsUrl(source: SurfaceSource): string {
  const row = cv216Sources().find((s) => s.id === source);
  if (!row || row.licenceId !== 'CC0-1.0') throw new Error('source_not_listed');
  return row.termsUrl;
}

/** At most this many redirects per request (security review L1). */
export const MAX_REDIRECTS = 3;
/**
 * Paced HTTP GET with a byte cap. Redirects are followed by hand (`redirect: 'manual'`, at most `MAX_REDIRECTS` hops) and every
 * `Location` is host-checked BEFORE it is requested (security review L1). The body is streamed and the read aborted as soon as it passes
 * the cap (L2), whatever `content-length` claims.
 */
function makeClient(deps: FetchDeps, log?: string[]) {
  let last: number | null = null;
  return {
    async wait(gapMs: number) {
      if (last === null) return;
      const d = last + gapMs - deps.now();
      if (d > 0) await deps.sleep(d);
    },
    async get(url: string, hosts: readonly string[], cap: number): Promise<Buffer> {
      let current = url;
      try {
        for (let hop = 0; ; hop++) {
          if (!hostAllowed(current, hosts))
            throw new Error(hop ? 'redirect_host_refused' : 'host_refused');
          log?.push(current);
          const res = await deps.fetch(current, {
            headers: { 'User-Agent': USER_AGENT },
            redirect: 'manual',
          });
          if (res.status >= 300 && res.status < 400) {
            await res.body?.cancel().catch(() => undefined);
            const location = res.headers.get('location');
            if (!location) throw new Error('redirect_without_location');
            if (hop >= MAX_REDIRECTS) throw new Error('too_many_redirects');
            current = new URL(location, current).href;
            continue;
          }
          if (!res.ok) throw new Error(`http_${res.status}`);
          const len = Number(res.headers.get('content-length') ?? '0');
          if (len > cap) throw new Error('download_too_large');
          return await readCapped(res, cap);
        }
      } finally {
        last = deps.now();
      }
    },
  };
}

/** Reads a response body chunk by chunk and aborts the stream as soon as it passes `cap` bytes. */
async function readCapped(res: Response, cap: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new Error('download_too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function parseJsonObject(buf: Buffer, code: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error(code);
  }
  const r = rec(v);
  if (!r) throw new Error(code);
  return r;
}

async function isMissingOrEmptyDir(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return false;
    return (await readdir(path)).length === 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw e;
  }
}

async function readTermsSha(dir: string, source: SurfaceSource, termsUrl: string): Promise<string> {
  let buf: Buffer;
  try {
    buf = await readRegular(join(dir, `terms-${source}.json`), 1024 * 1024);
  } catch {
    throw new Error('terms_page_missing');
  }
  const t = parseJsonObject(buf, 'terms_page_invalid');
  if (t.url !== termsUrl || typeof t.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(t.sha256))
    throw new Error('terms_page_invalid');
  return t.sha256;
}

/** `--terms-only`: fetch the source's terms page once per wave and record `<out>/terms-<source>.json` (never overwritten). */
export async function fetchTerms(
  opts: { source: SurfaceSource; out: string } & FetchDeps,
): Promise<Record<string, unknown>> {
  const url = sourceTermsUrl(opts.source);
  const host = new URL(url).hostname;
  const page = await makeClient(opts).get(url, [host], JSON_CAP);
  const record = {
    url,
    fetchedAt: new Date(opts.now()).toISOString(),
    sha256: sha256(page),
    bytes: page.length,
  };
  await ensurePrivateDir(opts.out);
  await writeNewFile(join(opts.out, `terms-${opts.source}.json`), stableJson(record));
  return record;
}

export interface FetchSourceOptions extends FetchDeps {
  selection: unknown;
  source: SurfaceSource;
  only?: string;
  out: string;
  /** Where `terms-<source>.json` lives; defaults to `out`. */
  termsDir?: string;
  /** Optional request log (tests, CLI summary). */
  requests?: string[];
}

/** Fetches every allow-listed item of `source` (or the one `only` item); returns the written receipts. */
export async function fetchSource(o: FetchSourceOptions): Promise<Record<string, unknown>[]> {
  if (o.source === 'polyhaven' && !o.only) throw new Error('polyhaven_only_required');
  let entries = allowList(o.selection, o.source);
  if (o.only !== undefined) {
    entries = entries.filter((e) => e.key === o.only);
    if (entries.length !== 1) throw new Error('not_allow_listed');
  }
  const termsUrl = sourceTermsUrl(o.source);
  const termsPageSha256 = await readTermsSha(o.termsDir ?? o.out, o.source, termsUrl);
  const base = join(o.out, o.source);
  for (const e of entries)
    if (!(await isMissingOrEmptyDir(join(base, e.key))))
      throw new Error(`item_dir_not_empty:${e.key}`);
  await ensurePrivateDir(base);
  const http = makeClient(o, o.requests);
  const receipts: Record<string, unknown>[] = [];
  for (const entry of entries) {
    const dir = join(base, entry.key);
    let zipSha256: string | null = null;
    let files: FileRecord[];
    let skipped: string[] = [];
    let physicalSize: PhysicalSize;
    let authors: string[] | undefined;
    let metaBytes: Buffer;
    let integrity: ReceiptInput['integrity'];
    if (o.source === 'ambientcg') {
      await http.wait(AMBIENTCG_ITEM_GAP_MS);
      metaBytes = await http.get(ambientMetaUrl(entry.upstreamId), AMBIENT_HOSTS, JSON_CAP);
      const meta = parseJsonObject(metaBytes, 'ambientcg_meta_invalid');
      const assetId = ambientAsset(meta).assetId;
      if (assetId !== undefined && assetId !== entry.upstreamId)
        throw new Error('ambientcg_meta_id_mismatch');
      integrity = { assetIdChecked: assetId === entry.upstreamId };
      const pick = pickAmbientDownload(meta);
      physicalSize = ambientPhysicalSize(meta);
      const zip = await http.get(pick.url, AMBIENT_ZIP_HOSTS, ZIP_CAP);
      zipSha256 = sha256(zip);
      planZip(zip); // structure and image facts: refuse before anything is written
      await ensurePrivateDir(dir);
      await writeNewFile(join(dir, 'upstream-meta.json'), metaBytes);
      ({ files, skipped } = await extractZipSafe(zip, dir));
    } else {
      await http.wait(POLYHAVEN_REQUEST_GAP_MS);
      metaBytes = await http.get(polyhavenInfoUrl(entry.upstreamId), POLYHAVEN_HOSTS, JSON_CAP);
      const info = parseJsonObject(metaBytes, 'polyhaven_info_invalid');
      if (info.type !== undefined && info.type !== 1) throw new Error('polyhaven_not_texture');
      physicalSize = polyhavenPhysicalSize(info);
      authors = polyhavenAuthors(info);
      await http.wait(POLYHAVEN_REQUEST_GAP_MS);
      const filesJson = parseJsonObject(
        await http.get(polyhavenFilesUrl(entry.upstreamId), POLYHAVEN_HOSTS, JSON_CAP),
        'polyhaven_files_invalid',
      );
      const picks = pickPolyhavenFiles(filesJson);
      const maps: { name: string; data: Buffer }[] = [];
      const md5Unverified: string[] = [];
      for (const f of picks) {
        await http.wait(POLYHAVEN_REQUEST_GAP_MS);
        const data = await http.get(f.url, POLYHAVEN_HOSTS, MAP_CAP);
        const name = `${entry.upstreamId}_${f.suffix}_2k.${f.ext}`;
        if (f.md5 && createHash('md5').update(data).digest('hex') !== f.md5)
          throw new Error('polyhaven_md5_mismatch');
        if (!f.md5) md5Unverified.push(name);
        maps.push({ name, data });
      }
      integrity = { md5Unverified: md5Unverified.sort() };
      files = maps.map((m) => fileRecord(m.name, m.data));
      await ensurePrivateDir(dir);
      await writeNewFile(join(dir, 'upstream-meta.json'), metaBytes);
      for (const m of maps) await writeNewFile(join(dir, m.name), m.data);
    }
    const receipt = buildReceipt({
      source: o.source,
      entry,
      fetchedAt: new Date(o.now()).toISOString(),
      zipSha256,
      files,
      skipped,
      termsUrl,
      termsPageSha256,
      physicalSize,
      upstreamMetaSha256: sha256(metaBytes),
      ...(authors ? { authors } : {}),
      integrity,
    });
    await writeNewFile(join(dir, 'receipt.json'), stableJson(receipt));
    receipts.push(receipt);
  }
  return receipts;
}
