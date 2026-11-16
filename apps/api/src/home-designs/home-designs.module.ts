import { Module } from '@nestjs/common';
import { HomesModule } from '../homes/homes.module';
import { HomeDesignsController } from './home-designs.controller';
import { HomeDesignsService } from './home-designs.service';

@Module({
  imports: [HomesModule],
  controllers: [HomeDesignsController],
  providers: [HomeDesignsService],
  exports: [HomeDesignsService],
})
export class HomeDesignsModule {}
