import { Global, Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PRIVATE_S3_OPTIONS, PrivateStorageService } from './private-storage.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  providers: [
    StorageService,
    // M9-1a §4: null when S3_PRIVATE_BUCKET is unset; PrivateStorageService is then disabled.
    { provide: PRIVATE_S3_OPTIONS, inject: [AppConfigService], useFactory: (config: AppConfigService) => config.privateS3 },
    PrivateStorageService,
  ],
  exports: [StorageService, PrivateStorageService],
})
export class StorageModule {}
