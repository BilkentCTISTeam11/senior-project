import { Module } from '@nestjs/common';
import { HomesModule } from '../homes/homes.module';
import { RoomsModule } from '../rooms/rooms.module';
import { HomeDesignsController } from './home-designs.controller';
import { HomeDesignsService } from './home-designs.service';

@Module({
  imports: [HomesModule, RoomsModule],
  controllers: [HomeDesignsController],
  providers: [HomeDesignsService],
  exports: [HomeDesignsService],
})
export class HomeDesignsModule {}
