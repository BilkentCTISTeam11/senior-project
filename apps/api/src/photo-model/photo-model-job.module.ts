import { VendorModelListController } from './vendor-model-list.controller';
import { VendorModelListStore } from './vendor-model-list.store';
import { VendorNoticeSweep } from './vendor-notice.sweep';
import { VendorMaterialsController } from './vendor-materials.controller';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ASSET_QUEUE } from '@keyif/jobs';
import { PHOTO_MODEL_QUEUE, PHOTO_MODEL_SCULPT_QUEUE } from '@keyif/jobs/photo-model';
import { AiModule } from '../ai/ai.module';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { AdminAssetPhotoModelController } from './admin-asset-photo-model.controller';
import { AdminPhotoModelController } from './admin-photo-model.controller';
import { PHOTO_MODEL_BUILDER, ThreadedPhotoModelBuilder } from './photo-model-builder';
import { VendorPhotoModelController } from './photo-model.controller';
import { MaterialLibraryService } from './material-library.service';
import { PhotoModelAcceptSweep } from './accept.sweep';
import { PhotoModelAcceptService } from './photo-model-accept.service';
import { PhotoModelModule } from './photo-model.module';
import { PHOTO_MODEL_SCULPT_JOBS } from './agent-loop';
import { PHOTO_MODEL_JOBS, PhotoModelJobQueue, PhotoModelRunner, PhotoModelSculptJobQueue } from './photo-model.runner';
import { PhotoModelService } from './photo-model.service';
import { PhotoModelPurgeSweep } from './photo-model.sweep';

/**
 * OC-10a part 7: the photo model job in the API: the runner (a timer, off under NODE_ENV=test and while
 * `PHOTO_MODEL_ENABLED` is false), the purge sweep (a timer of its own, whatever the switch says), the service and the
 * vendor's routes. The stores and the photo-set seam come from `PhotoModelModule`; `CaptureEvidenceService`,
 * `ProductPhotoSetService`, `StorageService`, `PrismaService` and the tenancy services from their global modules; the
 * queues' connection from `AssetsModule`'s `BullModule.forRootAsync`. Three queues: the photo-model queue for the worker's two
 * jobs (`PhotoModelJobQueue`), the asset queue for the accept's `process-asset` (`PhotoModelAcceptService`, the accept sweep),
 * and (OC-17 part A2) the sculpt queue for the DETAILED engine's build job (`PhotoModelSculptJobQueue`).
 */
@Module({
  imports: [AiModule, ConsentPolicyModule, PhotoModelModule, BullModule.registerQueue({ name: ASSET_QUEUE }, { name: PHOTO_MODEL_QUEUE }, { name: PHOTO_MODEL_SCULPT_QUEUE })],
  controllers: [VendorPhotoModelController, VendorModelListController, VendorMaterialsController, AdminPhotoModelController, AdminAssetPhotoModelController],
  providers: [
    // PhotoModelPause comes from PhotoModelModule (one instance for the runner, the routes and the photo-set seam).
    PhotoModelService,
    // Part 10: the vendor's accept (the asset queue registered above carries its process-asset job).
    PhotoModelAcceptService,
    // OC-37: a vendor's models across all products.
    VendorModelListStore,
    // OC-37 §6: the vendor's mail when a round ends.
    VendorNoticeSweep,
    PhotoModelRunner,
    PhotoModelPurgeSweep,
    // Review of part 10: the accepted models' outbox, automatic turn-downs and file deletes.
    PhotoModelAcceptSweep,
    PhotoModelJobQueue,
    { provide: PHOTO_MODEL_JOBS, useExisting: PhotoModelJobQueue },
    PhotoModelSculptJobQueue,
    { provide: PHOTO_MODEL_SCULPT_JOBS, useExisting: PhotoModelSculptJobQueue },
    // OC-30 step 2: the material library, read by DETAILED rounds with material selection.
    MaterialLibraryService,
    ThreadedPhotoModelBuilder,
    { provide: PHOTO_MODEL_BUILDER, useExisting: ThreadedPhotoModelBuilder },
  ],
  exports: [PhotoModelService, PhotoModelRunner, PhotoModelPurgeSweep],
})
export class PhotoModelJobModule {}
