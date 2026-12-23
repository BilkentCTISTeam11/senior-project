import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { type sniffDocument } from '../common/document-file';
import { PrivateStorageService } from './private-storage.service';
import { StorageService } from './storage.service';
import { copyOldVendorFile, newVendorFileKey, parseVendorFileKey, type VendorFileArea } from './vendor-files';

/** GENEL-04: the only way the controllers store, open and delete vendor documents and appeal files. */
@Injectable()
export class VendorFilesService {
  private readonly log = new Logger(VendorFilesService.name);

  constructor(
    private readonly storage: PrivateStorageService,
    private readonly asset: StorageService,
  ) {}

  /** Stores a checked file and returns its key. Without a private bucket the upload is refused, never stored publicly. */
  async store(vendorId: string, area: VendorFileArea, type: NonNullable<ReturnType<typeof sniffDocument>>, body: Buffer): Promise<string> {
    this.assertEnabled();
    return this.storage.put(newVendorFileKey(vendorId, area, type.ext), body, type.contentType);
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
   * Call inside the transaction that removes the row, before it commits. Only a file from before GENEL-04 has something here: its
   * original in the asset bucket, which nothing would find again without the row. A failure rolls the removal back.
   */
  async removeOriginal(key: string): Promise<void> {
    if (!parseVendorFileKey(key)?.old) return;
    try {
      await this.asset.deleteStrict(key);
    } catch {
      throw new ServiceUnavailableException({ code: 'DOCUMENT_DELETE_FAILED', message: 'The document could not be deleted. Try again.' });
    }
  }

  /** Call after the row is gone. Never throws: what could not be deleted has no row any more, so VendorFilesSweep deletes it. */
  async removePrivate(key: string): Promise<void> {
    const file = parseVendorFileKey(key);
    if (!file || !this.storage.enabled) return;
    await this.storage.delete(file.privateKey).catch(() => this.log.warn({ event: 'vendor_files.delete_failed' }));
  }

  private assertEnabled(): void {
    if (!this.storage.enabled) {
      throw new ServiceUnavailableException({ code: 'PRIVATE_STORAGE_OFF', message: 'Documents are not available right now.' });
    }
  }
}
