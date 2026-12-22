import { Module } from '@nestjs/common';
import { PHOTO_SET_RUN_SEAM } from '../capture-evidence/photo-set-run.seam';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { PhotoModelAcceptStore } from './accept-store';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { PHOTO_MODEL_CHARGE, ScanCreditsCharge } from './charge';
import { PhotoModelAdminReview } from './photo-model-admin-review';
import { PhotoModelPause } from './photo-model.pause';
import { PhotoSetRunGuard } from './photo-set-run.guard';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore } from './run-store';

/**
 * OC-10a parts 2b and 7: the photo model job's stores, and what a run has to say about its photo set. Nothing here runs by
 * itself and nothing is routed. `PrismaService` comes from its global module.
 *
 * `PHOTO_SET_RUN_SEAM` is provided HERE, once (`PhotoSetRunGuard`), and `CaptureEvidenceModule` imports this module for
 * it: the photo-set service asks the seam before a set is replaced or grows. This module imports nothing of the evidence
 * side, so the two do not form a cycle. The runner, the routes and the purge live in `PhotoModelJobModule`.
 *
 * Review of part 9 (minor 11): `PhotoModelPause` is provided here too, once, so the seam reads the pause the runner sets
 * (the job module imports this module and gets the same instance).
 */
@Module({
  // Review of 82ad7418 (m2): the consent policy for the retry's grant check (`PhotoModelAdminReview`). A leaf module (it
  // imports nothing of the app), so no cycle.
  imports: [ConsentPolicyModule],
  providers: [
    PhotoModelRunStore, PhotoModelRoundStore, PhotoModelPause, PhotoSetRunGuard, { provide: PHOTO_SET_RUN_SEAM, useExisting: PhotoSetRunGuard },
    // Part 10: the admin's approve, reject and detail of an accepted photo model (`AdminModule` imports this module for it),
    // and (review) the accepts' statements.
    PhotoModelAdminReview, PhotoModelAcceptStore,
    // OC-17 B4 (spec §4), OC-36: the credits port, bound to the vendor's scan credits (a stateless service over Prisma, so its own instance here).
    VendorScanCreditsService, { provide: PHOTO_MODEL_CHARGE, useClass: ScanCreditsCharge },
  ],
  exports: [VendorScanCreditsService, PHOTO_MODEL_CHARGE, PhotoModelRunStore, PhotoModelRoundStore, PhotoModelPause, PHOTO_SET_RUN_SEAM, PhotoModelAdminReview, PhotoModelAcceptStore],
})
export class PhotoModelModule {}
