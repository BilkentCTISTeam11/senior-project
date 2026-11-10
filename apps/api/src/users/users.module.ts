import { Module } from '@nestjs/common';
import { CaptureModule } from '../capture/capture.module';
import { ReviewsModule } from '../reviews/reviews.module';
import { AccountDeletionService } from './account-deletion.service';
import { ConsentEvidenceService } from './consent-evidence.service';
import { UsersController } from './users.controller';
import { CAPTURE_CONSENT_REQUIRED_VERSION, captureConsentVersionProvider } from './consent';

@Module({
  imports: [CaptureModule, ReviewsModule],
  controllers: [UsersController],
  providers: [captureConsentVersionProvider, AccountDeletionService, ConsentEvidenceService],
  // 3b (consent API) writes grant/withdraw evidence through the same service.
  exports: [CAPTURE_CONSENT_REQUIRED_VERSION, ConsentEvidenceService],
})
export class UsersModule {}
