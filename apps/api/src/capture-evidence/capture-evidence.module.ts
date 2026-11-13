import { Global, Module } from '@nestjs/common';
import { EvidenceStorage } from '../storage/evidence-storage.service';
import { VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController } from './capture-evidence.controller';
import { CaptureEvidenceService } from './capture-evidence.service';
import { CaptureEvidenceSweep } from './capture-evidence.sweep';

/**
 * OC-05 capture evidence. Global so that the approve path (admin) and, later, the review and judge items reach the service
 * without each module importing this one. `EvidenceStorage` is provided only here and not exported: nothing outside this
 * module can address the evidence bucket.
 */
@Global()
@Module({
  controllers: [VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController],
  providers: [EvidenceStorage, CaptureEvidenceService, CaptureEvidenceSweep],
  exports: [CaptureEvidenceService],
})
export class CaptureEvidenceModule {}
