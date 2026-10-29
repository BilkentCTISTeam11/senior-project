import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { CAPTURE_CONSENT_REQUIRED_VERSION, captureConsentVersionProvider } from './consent';

@Module({
  controllers: [UsersController],
  providers: [captureConsentVersionProvider],
  exports: [CAPTURE_CONSENT_REQUIRED_VERSION],
})
export class UsersModule {}
