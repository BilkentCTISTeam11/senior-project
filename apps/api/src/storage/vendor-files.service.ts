import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { type sniffDocument } from '../common/document-file';
import { FileBucket, type Prisma } from '../generated/prisma/client';
import { addPendingFileDeletions } from '../projects/pending-file-deletions';
import { PrivateStorageService } from './private-storage.service';
import { StorageService } from './storage.service';
import { copyOldVendorFile, newVendorFileKey, parseVendorFileKey, type VendorFileArea, type VendorFileKey } from './vendor-files';

type DocumentType = NonNullable<ReturnType<typeof sniffDocument>>;

/** GENEL-04: the only way the controllers store, open and delete vendor documents and appeal files. */
@Injectable()
export class VendorFilesService {
  constructor(
    private readonly storage: PrivateStorageService,
    private readonly asset: StorageService,
  ) {}

  /** The key of a new file. Without a private bucket the upload is refused, never stored publicly. */
  newKey(vendorId: string, area: VendorFileArea, type: DocumentType): string {
    this.assertEnabled();
    return newVendorFileKey(vendorId, area, type.ext);
  }

  /** Stores a checked file. GENEL-23: call it through `withNewFiles`, which knows when the file may be deleted again. */
  put(key: string, type: DocumentType, body: Buffer): Promise<string> {
    return this.storage.put(key, body, type.contentType);
  }

  /**
   * A link that works for five minutes. It always names the private bucket: a file from before GENEL-04 is copied there first, so
   * neither the public address nor the old key is ever handed out.
   */
  async link(key: string): Promise<string> {
    this.assertEnabled();
    const file = parseVendorFileKey(key);
    if (!file || (file.old && (await copyOldVendorFile(this.asset, this.storage, key)) === 'missing')) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found.' });
    }
    return this.storage.presignGet(file.privateKey);
  }

  /**
   * GENEL-23: call before the transaction that removes a row, with the key the row holds now. A file from before GENEL-04 gets its
   * private copy here, as opening it does: its original goes inside the transaction, and a transaction that fails after that must
   * lose nothing. No row is locked while the file is copied.
   */
  async copyBeforeRemoval(key: string | undefined): Promise<void> {
    if (!key || !parseVendorFileKey(key)?.old) return;
    this.assertEnabled();
    await copyOldVendorFile(this.asset, this.storage, key).catch(() => this.refuseRemoval());
  }

  /**
   * GENEL-23: call inside the transaction that removes the row, with the key of the locked row and the one given to `copyBeforeRemoval`.
   * After the commit, `deleteNow` deletes the returned private file, which is only recorded here; for an old file with `keepRecord`,
   * since another removal or an opening may still be writing the same copy. The original of an old file is deleted here: nothing would
   * find it again without the row. Whatever fails rolls the removal back.
   */
  async removeInTransaction(tx: Prisma.TransactionClient, key: string, copiedKey?: string): Promise<VendorFileKey | null> {
    const file = parseVendorFileKey(key);
    if (!file) return null;
    if (file.old && key !== copiedKey) this.refuseRemoval(); // the row changed meanwhile: this file has no copy yet
    await addPendingFileDeletions(tx, FileBucket.PRIVATE, [file.privateKey]);
    if (file.old) await this.asset.deleteStrict(key).catch(() => this.refuseRemoval());
    return file;
  }

  private refuseRemoval(): never {
    throw new ServiceUnavailableException({ code: 'DOCUMENT_DELETE_FAILED', message: 'The document could not be deleted. Try again.' });
  }

  private assertEnabled(): void {
    if (!this.storage.enabled) {
      throw new ServiceUnavailableException({ code: 'PRIVATE_STORAGE_OFF', message: 'Documents are not available right now.' });
    }
  }
}
