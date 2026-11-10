import { Module } from '@nestjs/common';
import { CaptureModule } from '../capture/capture.module';
import { UsersController } from './users.controller';
import { CAPTURE_CONSENT_REQUIRED_VERSION, captureConsentVersionProvider } from './consent';

@Module({
  imports: [CaptureModule],
  controllers: [UsersController],
  providers: [captureConsentVersionProvider],
  exports: [CAPTURE_CONSENT_REQUIRED_VERSION],
})
export class UsersModule {}
