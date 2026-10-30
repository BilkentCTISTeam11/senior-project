import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { ConfigLinesModule } from '../config-lines/config-lines.module';
import { RoomsModule } from '../rooms/rooms.module';
import { SharingController } from './sharing.controller';
import { SharingService } from './sharing.service';

@Module({
  imports: [CatalogModule, RoomsModule, ConfigLinesModule],
  controllers: [SharingController],
  providers: [SharingService],
})
export class SharingModule {}
