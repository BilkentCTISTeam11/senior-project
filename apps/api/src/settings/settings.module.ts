import { Global, Module } from '@nestjs/common';
import { SettingsService } from './settings.service';

/** Global: registration, vendor appeals and the admin queues read the A18 settings. */
@Global()
@Module({
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
