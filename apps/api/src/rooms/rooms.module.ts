import { BullModule } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { Module } from '@nestjs/common';
import { DesignsController } from './designs.controller';
import { DesignsService } from './designs.service';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';
import { UsersModule } from '../users/users.module';
import { HomesModule } from '../homes/homes.module';

@Module({
  imports: [UsersModule, HomesModule, BullModule.registerQueue({ name: ROOM_CAPTURE_QUEUE })],
  controllers: [RoomsController, DesignsController],
  providers: [RoomsService, DesignsService],
  exports: [RoomsService, DesignsService],
})
export class RoomsModule {}
