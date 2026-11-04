import { BullModule } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { Module } from '@nestjs/common';
import { DesignsController } from './designs.controller';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider, ModularCatalogProvider } from './modular-catalog.provider';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [UsersModule, BullModule.registerQueue({ name: ROOM_CAPTURE_QUEUE })],
  controllers: [RoomsController, DesignsController],
  // MOD-1a §5: the empty modular catalogue; MOD-1b binds the DB-backed provider here.
  providers: [RoomsService, DesignsService, { provide: ModularCatalogProvider, useClass: EmptyModularCatalogProvider }],
  exports: [RoomsService, DesignsService],
})
export class RoomsModule {}
