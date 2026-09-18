import { Module } from '@nestjs/common';
import { DesignsController } from './designs.controller';
import { DesignsService } from './designs.service';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';

@Module({
  controllers: [RoomsController, DesignsController],
  providers: [RoomsService, DesignsService],
  exports: [RoomsService, DesignsService],
})
export class RoomsModule {}
