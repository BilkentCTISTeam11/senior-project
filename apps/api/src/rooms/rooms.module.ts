import { BullModule } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { Module } from '@nestjs/common';
import { DesignsController } from './designs.controller';
import { DesignsService } from './designs.service';
import { DesignBakesController } from './design-bakes.controller';
import { DesignBakesService } from './design-bakes.service';
import { DbModularCatalogProvider, ModularCatalogProvider } from './modular-catalog.provider';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';
import { CaptureModule } from '../capture/capture.module';
import { UsersModule } from '../users/users.module';
import { HomesModule } from '../homes/homes.module';

@Module({
  imports: [UsersModule, HomesModule, CaptureModule, BullModule.registerQueue({ name: ROOM_CAPTURE_QUEUE })],
  controllers: [RoomsController, DesignsController, DesignBakesController],
  // MOD-1b §6: the DB-backed modular catalogue (MOD-1a bound the empty one).
  providers: [RoomsService, DesignsService, DesignBakesService, { provide: ModularCatalogProvider, useClass: DbModularCatalogProvider }],
  exports: [RoomsService, DesignsService, DesignBakesService],
})
export class RoomsModule {}
