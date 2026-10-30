import { Module } from '@nestjs/common';
import { DetectorModelController } from './detector-model.controller';
import { DetectorModelService } from './detector-model.service';

/** M9-1a: capture-side services that are not room documents (the on-device detector model download). */
@Module({
  controllers: [DetectorModelController],
  providers: [DetectorModelService],
})
export class CaptureModule {}
