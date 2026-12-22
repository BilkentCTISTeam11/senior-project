/**
 * OC-36: the material library as one pack on disk, the way from the test library to the live one. `pack.json` holds every row
 * (without ids) and the list of its objects; `objects/<sha256>.<ext>` holds their bytes. Pure: the export script
 * (`scripts/matlib-pack.ts`) writes it, the loader (`src/scripts/library-load.ts`) reads it.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { LIBRARY_CLASSES } from './library-material';

/** What `StorageService.getLibraryMap` reads: the key form and the size it accepts. */
export const LIBRARY_OBJECT_KEY = /^matlib\/([a-z0-9][a-z0-9.-]{0,31})\/([0-9a-f]{64})\.(jpg|png)$/;
export const LIBRARY_OBJECT_MAX_BYTES = 2 * 1_048_576;

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const iso = z.string().datetime();
const mapRef = z.object({ key: z.string().regex(LIBRARY_OBJECT_KEY), sha256: sha, px: z.number(), bytes: z.number().int().positive(), mime: z.enum(['image/jpeg', 'image/png']) }).strict();
const https = z.string().max(500).regex(/^https:\/\/[^\s"'<>]+$/);
const text = z.string().min(1).max(300);
const json = z.record(z.string(), z.unknown());

export const libraryPackRowSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,119}$/), revision: z.number().int().positive(), libraryVersion: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,31}$/),
  source: z.enum(['POLYHAVEN', 'AMBIENTCG', 'GENERATED', 'PARAMETRIC']), sourceAssetId: z.string().nullable(), sourceUrl: https.nullable(),
  licenceId: z.enum(['CC0-1.0', 'OWN']), licenceUrl: https, licencePageSha256: sha.nullable(), licenceFetchedAt: iso.nullable(), author: text, changes: z.string().min(1).max(2000),
  fileShas: z.record(z.string(), sha), derivedFrom: z.string().nullable(), class: z.enum(LIBRARY_CLASSES), family: text, nameTr: text, nameEn: text, tags: z.array(z.string().max(120)).max(100),
  colourLab: z.array(z.number()), contrast: z.number().nullable(), anisotropy: z.number().nullable(), grainAngleDeg: z.number().nullable(), features: json,
  repeatWidthMm: z.number().positive(), repeatHeightMm: z.number().positive(), scaleEstimated: z.boolean(), tintMode: z.enum(['GAIN', 'TWO_POINT', 'FIXED', 'FACTOR']), params: json,
  maps: z.object({ colour: mapRef.optional(), normal: mapRef.optional(), mr: mapRef.optional(), alpha: mapRef.optional() }).strict(),
  masterKeys: json, thumbKey: z.string().regex(LIBRARY_OBJECT_KEY).nullable(), sphereKey: z.string().regex(LIBRARY_OBJECT_KEY).nullable(),
  level: z.enum(['INGESTED', 'REVIEWED']), visible: z.boolean(), hiddenReason: z.string().nullable(), aiPickable: z.boolean(), duplicateOf: z.string().nullable(), variationGroup: z.string().nullable(), reviewedAt: iso.nullable(),
}).strict().superRefine((row, ctx) => {
  const say = (message: string) => ctx.addIssue({ code: 'custom', message: `${row.slug}: ${message}` });
  const downloaded = row.source === 'POLYHAVEN' || row.source === 'AMBIENTCG';
  if (downloaded !== (row.licenceId === 'CC0-1.0')) say('the licence does not fit the source');
  if (downloaded && (!row.licencePageSha256 || !row.licenceFetchedAt || !row.sourceUrl || !row.sourceAssetId || Object.keys(row.fileShas).length === 0)) say('the licence record or the masters\' sha256 are missing');
  if (row.aiPickable && (row.level !== 'REVIEWED' || !row.reviewedAt || !row.visible)) say('pickable without a review');
});
export type LibraryPackRow = z.infer<typeof libraryPackRowSchema>;

export const libraryPackSchema = z.object({
  format: z.literal(1), exportedAt: iso, libraryVersions: z.array(z.string()).min(1),
  rows: z.array(libraryPackRowSchema).min(1),
  objects: z.array(z.object({ key: z.string().regex(LIBRARY_OBJECT_KEY), sha256: sha, bytes: z.number().int().positive().max(LIBRARY_OBJECT_MAX_BYTES), mime: z.enum(['image/jpeg', 'image/png']) }).strict()),
}).strict().superRefine((pack, ctx) => {
  const say = (message: string) => ctx.addIssue({ code: 'custom', message });
  const objects = new Map(pack.objects.map((object) => [object.key, object]));
  if (objects.size !== pack.objects.length) say('an object is listed twice');
  for (const object of pack.objects) {
    const [, , digest, ext] = LIBRARY_OBJECT_KEY.exec(object.key)!;
    if (digest !== object.sha256) say(`${object.key}: the key is not its sha256`);
    if ((ext === 'png') !== (object.mime === 'image/png')) say(`${object.key}: the type does not fit the name`);
  }
  // (slug, revision) is unique over every release in the database.
  const seen = new Set<string>();
  const used = new Set<string>();
  for (const row of pack.rows) {
    const id = `${row.slug}@${row.revision}`;
    if (seen.has(id)) say(`${id} is in the pack twice`);
    seen.add(id);
    if (!pack.libraryVersions.includes(row.libraryVersion)) say(`${id}: release ${row.libraryVersion} is not named by the pack`);
    for (const ref of Object.values(row.maps)) {
      if (!ref) continue;
      const object = objects.get(ref.key);
      used.add(ref.key);
      if (!object || object.sha256 !== ref.sha256 || object.bytes !== ref.bytes || object.mime !== ref.mime) say(`${id}: ${ref.key} is not in the pack as the row says it`);
    }
    for (const key of [row.thumbKey, row.sphereKey]) if (key) { used.add(key); if (!objects.has(key)) say(`${id}: ${key} is not in the pack`); }
  }
  for (const row of pack.rows) if (row.duplicateOf && !pack.rows.some((other) => other.slug === row.duplicateOf)) say(`${row.slug}: duplicate of ${row.duplicateOf}, which is not in the pack`);
  for (const key of objects.keys()) if (!used.has(key)) say(`${key} belongs to no row`);
});
export type LibraryPack = z.infer<typeof libraryPackSchema>;
export type LibraryPackObject = LibraryPack['objects'][number];

/** The bytes begin as a file of their type does. */
export const looksLike = (bytes: Uint8Array, mime: string): boolean => (mime === 'image/png' ? [0x89, 0x50, 0x4e, 0x47] : [0xff, 0xd8, 0xff]).every((byte, i) => bytes[i] === byte);
export const packObjectFile = (object: Pick<LibraryPackObject, 'key'>): string => object.key.slice(object.key.lastIndexOf('/') + 1);
export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** What a review may change on a row that is already live (`--update-review`); everything else of a row is fixed. */
export const LIBRARY_REVIEW_FIELDS = ['class', 'family', 'nameTr', 'nameEn', 'tags', 'level', 'visible', 'hiddenReason', 'aiPickable', 'reviewedAt', 'features', 'duplicateOf', 'variationGroup'] as const satisfies readonly (keyof LibraryPackRow)[];

type StoredRow = { [K in keyof Omit<LibraryPackRow, 'licenceFetchedAt' | 'reviewedAt' | 'duplicateOf'>]: unknown } & { licenceFetchedAt: Date | null; reviewedAt: Date | null; duplicateOfId: string | null };
const PLAIN = Object.keys(libraryPackRowSchema.shape).filter((key) => !['licenceFetchedAt', 'reviewedAt', 'duplicateOf'].includes(key)) as (keyof StoredRow)[];

/** A stored row in the pack's form: no id, no reviewer id (people of the test database), no created/updated time. */
export function packRowOf(row: StoredRow, slugById: ReadonlyMap<string, string>): LibraryPackRow {
  return {
    ...Object.fromEntries(PLAIN.map((key) => [key, row[key] ?? null])),
    licenceFetchedAt: row.licenceFetchedAt?.toISOString() ?? null, reviewedAt: row.reviewedAt?.toISOString() ?? null,
    duplicateOf: row.duplicateOfId ? slugById.get(row.duplicateOfId) ?? row.duplicateOfId : null,
  } as LibraryPackRow;
}

/** JSON with every object's keys sorted (jsonb reorders them). */
export const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

/** The fields two rows differ in. */
export const packRowDiff = (a: LibraryPackRow, b: LibraryPackRow): (keyof LibraryPackRow)[] =>
  (Object.keys(libraryPackRowSchema.shape) as (keyof LibraryPackRow)[]).filter((key) => canonicalJson(a[key] ?? null) !== canonicalJson(b[key] ?? null));
