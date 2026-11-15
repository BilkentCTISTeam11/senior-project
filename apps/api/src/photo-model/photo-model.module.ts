import { Module } from '@nestjs/common';
import { PHOTO_SET_RUN_SEAM } from '../capture-evidence/photo-set-run.seam';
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
 */
@Module({
  providers: [PhotoModelRunStore, PhotoModelRoundStore, PhotoSetRunGuard, { provide: PHOTO_SET_RUN_SEAM, useExisting: PhotoSetRunGuard }],
  exports: [PhotoModelRunStore, PhotoModelRoundStore, PHOTO_SET_RUN_SEAM],
})
export class PhotoModelModule {}
