import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PhotoModelAcceptStore } from './accept-store';
import { type Prisma } from '../generated/prisma/client';
import { isPhotoModelAssetTier } from '../capture-evidence/evidence-purpose';
import { type PhotoModelObject, ReviewObjectError, StorageService } from '../storage/storage.service';
import { adminPhotoModelOf, type AdminPhotoModelView } from './admin-projection';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore } from './run-store';
import { isGlbKeyOf, parseRenders, type PhotoModelView } from './storage-keys';

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

/**
 * OC-10a part 10: what the admin's asset review (`AdminAssetsController`, `AdminAssetPhotoModelController`) has to do with
 * a photo model. Every method starts from the ASSET and reaches a run only through `runOfAcceptedAsset` (owner answer 3:
 * an admin sees a photo model only after the vendor accepted a version). Provided by `PhotoModelModule` (stores only, no
 * evidence side), so the admin module can import it without a cycle.
 *
 *  - approve: the photo set the model was built from (`photoSetForApproval`), which the approve transaction expires;
 *  - reject: the run is READY again (`afterRejection`), in the reject transaction;
 *  - detail: the `photoModel` block (`detail`); files: the accepted version's renders and GLB (`readFile`).
 */
@Injectable()
export class PhotoModelAdminReview {
  constructor(
    private readonly runs: PhotoModelRunStore,
    private readonly rounds: PhotoModelRoundStore,
    private readonly storage: StorageService,
    // Review of part 10: the accept rows (M1, M3, minor 1). Required by Nest DI; optional only for TypeScript.
    private readonly accepts?: PhotoModelAcceptStore,
  ) {}

  /** In the approve transaction (product lock held): the evidence id of the set the accepted model was built from, or null for any other asset. */
  async photoSetForApproval(tx: Prisma.TransactionClient, asset: { id: string; tier: string; repairSourceAssetId: string | null }): Promise<string | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    return this.runs.photoSetOfAcceptedAsset(asset.repairSourceAssetId ?? asset.id, tx);
  }

  /**
   * Review M1 (c) and M3, in the approve transaction (product lock held, run row locked here): a photo-model asset may be
   * approved only while a version still names it (else the admin would approve without its flags and its acceptance record:
   * 409 PHOTO_MODEL_NOT_LINKED). Returns who must still hold a consent (the set's uploader, the accepting user) and the set;
   * the caller takes their consent locks and reads the grants and the set again under them (`setStillLive`).
   */
  async approvalFacts(tx: Prisma.TransactionClient, assetId: string): Promise<{ evidenceId: string | null; consentHolders: string[]; setLive: boolean }> {
    const facts = await this.accepts?.decisionFacts(assetId, tx, true);
    if (!facts || !facts.linked) {
      throw new ConflictException({ code: 'PHOTO_MODEL_NOT_LINKED', message: 'No version of a model run names this model any more (it was accepted again, or its run is gone); it cannot be approved. Review the newer one.' });
    }
    return { evidenceId: facts.evidenceId, consentHolders: [facts.uploaderId, facts.acceptedById].filter((id): id is string => id !== null), setLive: facts.setLive && facts.uploaderId !== null && facts.acceptedById !== null };
  }

  /**
   * Review M1 (a), in the retry's transaction: a FAILED photo-model asset goes back to process-asset only while a version
   * still names it, its run is live with its set, and nothing else of the run is on its way to or in review (the run's row
   * locked). Otherwise 409 ASSET_NOT_RETRYABLE: the vendor accepts the version again.
   */
  async assertRetryable(tx: Prisma.TransactionClient, asset: { id: string; tier: string }): Promise<void> {
    if (!isPhotoModelAssetTier(asset.tier)) return;
    const facts = await this.accepts?.decisionFacts(asset.id, tx, true);
    if (!facts || !facts.linked || !facts.runLive || !facts.setLive || facts.otherOnItsWay) {
      throw new ConflictException({ code: 'ASSET_NOT_RETRYABLE', message: 'This photo model can no longer be retried here; the vendor must accept the version again.' });
    }
  }

  /** The costs page's `retryable` for a photo-model asset: the same rule as `assertRetryable`, read without locks. */
  async retryable(assetId: string): Promise<boolean> {
    const facts = await this.accepts?.decisionFacts(assetId);
    return !!facts && facts.linked && facts.runLive && facts.setLive && !facts.otherOnItsWay;
  }

  /** In the reject transaction: the run of a rejected photo model is READY again (the vendor may correct or accept another version). */
  async afterRejection(tx: Prisma.TransactionClient, asset: { id: string; tier: string }): Promise<string | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    return this.runs.readyAfterRejection(asset.id, tx);
  }

  /** The `photoModel` block of the admin detail, or null when the asset was not made by an accept (or its version was accepted again since). */
  async detail(asset: { id: string; tier: string }, canViewFiles: boolean): Promise<AdminPhotoModelView | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    const found = await this.runs.runOfAcceptedAsset(asset.id);
    if (!found) return null;
    const [versions, corrections, questions, filesDueAt] = await Promise.all([
      this.runs.versionsOfRunUnscoped(found.run.id), this.rounds.correctionsOfRunUnscoped(found.run.id), this.rounds.questionsOfRunUnscoped(found.run.id),
      this.runs.filesDueAt(found.run.id),
    ]);
    return adminPhotoModelOf({
      assetId: asset.id, run: found.run, acceptedVersionId: found.versionId, versions, corrections, questions, filesDueAt, canViewFiles,
      accept: { linked: found.linked, acceptance: found.acceptance, acceptedById: found.acceptedById },
    });
  }

  /**
   * One file of the accepted version behind an asset: one of its six renders, or its normalised GLB (the run's own file).
   * 404 when the asset was not made by an accept, the run's files are purged, the view is not among the version's renders,
   * or storage says the object is not what its key names; 503 PHOTO_MODEL_FILE_UNAVAILABLE when storage cannot answer. The
   * caller checks the admin's role first.
   */
  async readFile(assetId: string, file: { render: PhotoModelView } | 'glb'): Promise<PhotoModelObject> {
    const found = await this.runs.runOfAcceptedAsset(assetId);
    if (!found || found.run.purgedAt !== null) throw notFound();
    const version = (await this.runs.versionsOfRunUnscoped(found.run.id)).find((candidate) => candidate.id === found.versionId);
    if (!version || version.status !== 'READY' || version.filesPurged) throw notFound();
    const key = file === 'glb'
      ? (isGlbKeyOf(version.glbKey, version) ? version.glbKey : null)
      : parseRenders(version.renders, version)?.find((render) => render.view === file.render)?.key ?? null;
    if (!key) throw notFound();
    try {
      return await this.storage.getPhotoModelObject(key, { runId: found.run.id, n: version.n });
    } catch (error) {
      if (error instanceof ReviewObjectError && ['REVIEW_STORAGE_UNAVAILABLE', 'REVIEW_OBJECT_TIMEOUT', 'REVIEW_OBJECT_UNREADABLE'].includes(error.code)) {
        throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_FILE_UNAVAILABLE', message: 'The file cannot be read right now.' });
      }
      throw notFound();
    }
  }
}
