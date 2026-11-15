import { Module } from '@nestjs/common';
import { RoomsModule } from '../../rooms/rooms.module';
import { HomesModule } from '../homes.module';
import { HomeMergeController } from './merge.controller';
import { HomeMergeService } from './merge.service';

/** P3-4d merge endpoint; a module of its own because it needs both RoomsService and HomesService (like the capture endpoints). */
@Module({
  imports: [HomesModule, RoomsModule],
  controllers: [HomeMergeController],
  providers: [HomeMergeService],
})
export class HomeMergeModule {}
