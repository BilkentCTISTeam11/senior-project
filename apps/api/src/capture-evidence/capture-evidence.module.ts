import { Global, Module } from '@nestjs/common';
import { EvidenceStorage } from '../storage/evidence-storage.service';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController } from './capture-evidence.controller';
import { CaptureEvidenceService } from './capture-evidence.service';
import { CaptureEvidenceSweep } from './capture-evidence.sweep';

/**
 * OC-05 capture evidence. Global so that the approve path (admin) and, later, the review and judge items reach the service
 * without each module importing this one. `EvidenceStorage` is provided only here and not exported: nothing outside this
 * module can address the evidence bucket. The consent policy (a leaf module) gives the upload the OBJECT_CAPTURE versions.
 */
@Global()
@Module({
  imports: [ConsentPolicyModule],
  controllers: [VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController],
  providers: [EvidenceStorage, CaptureEvidenceService, CaptureEvidenceSweep],
  exports: [CaptureEvidenceService],
})
export class CaptureEvidenceModule {}
