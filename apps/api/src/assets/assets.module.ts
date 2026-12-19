import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CaptureAiModule } from '../capture-ai/capture-ai.module';
import { ASSET_QUEUE } from '@keyif/jobs';
import { AppConfigService } from '../config/app-config.service';
import { VendorAssetsController } from './vendor-assets.controller';

@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => {
        const url = new URL(config.redisUrl);
        return {
          connection: {
            host: url.hostname,
            port: Number(url.port || 6379),
            password: url.password || undefined,
            db: url.pathname && url.pathname !== '/' ? Number(url.pathname.slice(1)) : undefined,
          },
        };
      },
    }),
    BullModule.registerQueue({ name: ASSET_QUEUE }),
    CaptureAiModule,
  ],
  controllers: [VendorAssetsController],
  exports: [BullModule],
})
export class AssetsModule {}
