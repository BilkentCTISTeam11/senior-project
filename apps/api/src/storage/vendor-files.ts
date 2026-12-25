import { createHash, randomBytes } from 'node:crypto';
import { MAX_DOCUMENT_BYTES, sniffDocument } from '../common/document-file';
import { type PrismaService } from '../prisma/prisma.service';
import { PrivateObjectExistsError, type PrivateStorageService } from './private-storage.service';
import { type StorageService } from './storage.service';

/**
 * GENEL-04 (KVKK): vendor verification documents and appeal files. They live in the private bucket under `vendor-files/`.
 * Files stored before that are still named `vendors/<vendorId>/<area>/<file>` in their row and may still be in the (public)
 * asset bucket. Such a key has one fixed private key, so a row never has to be rewritten.
 */
export type VendorFileArea = 'documents' | 'appeals';
export const VENDOR_FILES_PREFIX = 'vendor-files/';
/** Where old files were: the asset bucket. Other `vendors/` objects are not ours and are never touched. */
export const OLD_VENDOR_FILES_PREFIX = 'vendors/';
/** An upload stores the object before its row, so an object without a row is left alone for this long. */
export const UNREFERENCED_AFTER_MS = 3_600_000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** An object of the private bucket: a new file, or the copy of an old one (`m-…`). Also the allow-list of the files that still have to go. */
export const PRIVATE_VENDOR_FILE = new RegExp(`^vendor-files/${UUID}/(?:documents|appeals)/(?:m-[0-9a-f]{40}|([0-9a-z]{8,9})-[0-9a-f]{12})\\.[a-z0-9]{1,5}$`);
const OLD_KEY = new RegExp(`^vendors/(${UUID})/(documents|appeals)/(?:([0-9a-z]{8,9})-[0-9a-f]{12}|[A-Za-z0-9][A-Za-z0-9_-]{0,199})\\.([a-z0-9]{1,5})$`);

export interface VendorFileKey {
  /** The key names an object of the asset bucket (stored before GENEL-04). */
  old: boolean;
  privateKey: string;
  /** From the key; null when it carries no time (a copy of an old file). */
  createdAt: number | null;
}

export function newVendorFileKey(vendorId: string, area: VendorFileArea, ext: string, now = Date.now()): string {
  return `${VENDOR_FILES_PREFIX}${vendorId}/${area}/${now.toString(36)}-${randomBytes(6).toString('hex')}.${ext}`;
}

/** Null for anything that is not a vendor file: callers treat it as "no such file" and never touch the object. */
export function parseVendorFileKey(key: string): VendorFileKey | null {
  const fresh = PRIVATE_VENDOR_FILE.exec(key);
  if (fresh) return { old: false, privateKey: key, createdAt: fresh[1] ? parseInt(fresh[1], 36) : null };
  const old = OLD_KEY.exec(key);
  if (!old) return null;
  const [, vendorId, area, time, ext] = old;
  // Hashed: a link to the private copy must not reveal the old address while the original is still in the public bucket.
  const name = createHash('sha256').update(key).digest('hex').slice(0, 40);
  return { old: true, privateKey: `${VENDOR_FILES_PREFIX}${vendorId}/${area}/m-${name}.${ext}`, createdAt: time ? parseInt(time, 36) : null };
}

type AssetSide = Pick<StorageService, 'readObject'>;
type PrivateSide = Pick<PrivateStorageService, 'head' | 'read' | 'put'>;

/** Copies an old file to its private key unless a copy is there. The original stays. */
export async function copyOldVendorFile(asset: AssetSide, storage: PrivateSide, oldKey: string): Promise<'copied' | 'present' | 'missing'> {
  const { privateKey } = parseVendorFileKey(oldKey)!;
  if (await storage.head(privateKey)) return 'present';
  const body = await asset.readObject(oldKey, MAX_DOCUMENT_BYTES);
  if (!body) return 'missing';
  try {
    await storage.put(privateKey, body, sniffDocument(body)?.contentType ?? 'application/octet-stream', { ifNoneMatch: true });
  } catch (error) {
    if (error instanceof PrivateObjectExistsError) return 'present'; // another opening copied it meanwhile
    throw error;
  }
  return 'copied';
}

/** Copy, read the copy back, compare every byte, and only then delete the original. `different`: the original was kept. */
export async function moveOldVendorFile(asset: AssetSide & Pick<StorageService, 'deleteStrict'>, storage: PrivateSide, oldKey: string): Promise<'moved' | 'different' | 'missing'> {
  const original = await asset.readObject(oldKey, MAX_DOCUMENT_BYTES);
  if (!original) return 'missing';
  await copyOldVendorFile(asset, storage, oldKey);
  const copy = await storage.read(parseVendorFileKey(oldKey)!.privateKey, MAX_DOCUMENT_BYTES);
  if (!copy?.equals(original)) return 'different';
  await asset.deleteStrict(oldKey);
  return 'moved';
}

/**
 * Every key a document or appeal row holds, of everybody or of one vendor. All in memory: at most five per vendor and appeal. The
 * sweep and the daily job (`FILE_KINDS`) delete what is not in here: WHOEVER ADDS A PLACE THAT HOLDS SUCH A KEY ADDS IT HERE.
 */
export async function referencedVendorFileKeys(prisma: Pick<PrismaService, 'vendorDocument' | 'vendorAppeal'>, vendorId?: string): Promise<string[]> {
  const documents = await prisma.vendorDocument.findMany({ where: { vendorId }, select: { key: true } });
  const appeals = await prisma.vendorAppeal.findMany({ where: { vendorId, documents: { not: [] } }, select: { documents: true } });
  return [...documents.map((d) => d.key), ...appeals.flatMap((a) => (a.documents as unknown as { key: string }[]).map((d) => d.key))];
}

/** The vendor files among `objects` (keys of one bucket) that no row points at. List the objects before reading the rows. */
export function findUnreferenced(objects: readonly string[], references: readonly string[], now = Date.now(), olderThan = UNREFERENCED_AFTER_MS): string[] {
  const kept = new Set(references.flatMap((key) => [key, parseVendorFileKey(key)?.privateKey ?? key]));
  return objects.filter((key) => {
    const parsed = parseVendorFileKey(key);
    return parsed !== null && !kept.has(key) && (parsed.createdAt === null || now - parsed.createdAt >= olderThan);
  });
}
