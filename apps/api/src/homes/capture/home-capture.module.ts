import { Module } from '@nestjs/common';
import { RoomsModule } from '../../rooms/rooms.module';
import { HomesModule } from '../homes.module';
import { HomeCaptureController } from './home-capture.controller';
import { HomeCaptureService } from './home-capture.service';

/** P3-2 capture endpoints; a module of its own because they need both RoomsService and HomesService. */
@Module({
  imports: [HomesModule, RoomsModule],
  controllers: [HomeCaptureController],
  providers: [HomeCaptureService],
})
export class HomeCaptureModule {}
