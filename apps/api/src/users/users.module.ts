import { Module } from '@nestjs/common';
import { CaptureModule } from '../capture/capture.module';
import { ProfessionalModule } from '../professional/professional.module';
import { ProjectsModule } from '../projects/projects.module';
import { ReviewsModule } from '../reviews/reviews.module';
import { AccountDeletionService } from './account-deletion.service';
import { ConsentEvidenceService } from './consent-evidence.service';
import { ConsentPolicyModule } from './consent-policy.module';
import { ConsentsController } from './consents.controller';
import { ConsentsService } from './consents.service';
import { TRAINING_PURGE_HOOK, noTrainingStore, TrainingPurgeService } from './training-purge';
import { UsersController } from './users.controller';
import { VendorConsentsController } from './vendor-consents.controller';

@Module({
  imports: [CaptureModule, ReviewsModule, ConsentPolicyModule, ProfessionalModule, ProjectsModule],
  // CaptureEvidenceService (OBJECT_CAPTURE withdrawal, `enabled`) comes from the global CaptureEvidenceModule.
  controllers: [UsersController, ConsentsController, VendorConsentsController],
  providers: [
    AccountDeletionService,
    ConsentEvidenceService,
    ConsentsService,
    TrainingPurgeService,
    // M9-3 §7: no training store exists yet. The training pipeline replaces this provider with its own purge before it reads any user data.
    { provide: TRAINING_PURGE_HOOK, useValue: noTrainingStore },
  ],
  // The consent policy stays reachable through UsersModule for RoomsModule and the e2e overrides; evidence is shared with other writers.
  exports: [ConsentPolicyModule, ConsentEvidenceService, TrainingPurgeService],
})
export class UsersModule {}
