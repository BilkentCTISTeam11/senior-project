import { Module } from '@nestjs/common';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore } from './run-store';

/**
 * OC-10a part 2b: the photo model job's stores. Nothing here runs by itself and nothing is routed: no runner, no timer, no
 * controller, no call. `PrismaService` comes from its global module.
 *
 * NOT imported by `AppModule` yet. Part 7 registers this module there when it adds the runner, and provides
 * `PHOTO_SET_RUN_SEAM` from here in place of `NO_PHOTO_SET_RUNS` (see `capture-evidence/photo-set-run.seam.ts`).
 */
@Module({
  providers: [PhotoModelRunStore, PhotoModelRoundStore],
  exports: [PhotoModelRunStore, PhotoModelRoundStore],
})
export class PhotoModelModule {}
