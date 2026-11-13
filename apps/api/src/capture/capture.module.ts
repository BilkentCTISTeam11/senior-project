import { Module } from '@nestjs/common';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { DetectorAccountGate } from './detector-account-gate';
import { DetectorModelController } from './detector-model.controller';
import { DetectorModelService } from './detector-model.service';
import { GeneratedModelsPurge } from './generated-models-purge';
import { ObjectCropsController } from './object-crops.controller';
import { ObjectCropsService } from './object-crops.service';

/** M9-1a/1b3: capture-side services that are not room documents (the detector model download, object crops). */
@Module({
  imports: [ConsentPolicyModule],
  controllers: [DetectorModelController, ObjectCropsController],
  providers: [DetectorModelService, DetectorAccountGate, ObjectCropsService, GeneratedModelsPurge],
  // Rooms purge crops and generated models on delete; the admin feature route and CAPTURE withdrawal purge them too.
  exports: [ObjectCropsService, DetectorAccountGate],
})
export class CaptureModule {}
