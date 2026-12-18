import { Global, Module } from '@nestjs/common';
import { EvidenceStorage } from '../storage/evidence-storage.service';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController } from './capture-evidence.controller';
import { CaptureEvidenceService } from './capture-evidence.service';
import { CaptureEvidenceSweep } from './capture-evidence.sweep';
import { PhotoModelModule } from '../photo-model/photo-model.module';
import { VendorProductPhotoSetController } from './product-photo-set.controller';
import { ProductPhotoSetService } from './product-photo-set.service';

/**
 * OC-05 capture evidence. Global so that the approve path (admin) and, later, the review and judge items reach the service
 * without each module importing this one. `EvidenceStorage` is provided only here and not exported: nothing outside this
 * module can address the evidence bucket. The consent policy (a leaf module) gives the upload the OBJECT_CAPTURE versions.
 *
 * OC-10a part 2a: the product photo set (`ProductPhotoSetService`, exported for the photo-model runner of part 7) lives here
 * because it writes the same table and bucket. `PHOTO_SET_RUN_SEAM` is the marked seam towards runs: since part 7 it is
 * provided by `PhotoModelModule` (the stores and `PhotoSetRunGuard`), imported here; `NO_PHOTO_SET_RUNS` stays for tests.
 */
@Global()
@Module({
  imports: [ConsentPolicyModule, PhotoModelModule],
  controllers: [VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController, VendorProductPhotoSetController],
  providers: [EvidenceStorage, CaptureEvidenceService, CaptureEvidenceSweep, ProductPhotoSetService],
  exports: [CaptureEvidenceService, ProductPhotoSetService],
})
export class CaptureEvidenceModule {}
