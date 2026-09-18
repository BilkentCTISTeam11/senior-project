import { Module } from '@nestjs/common';
import { AdminVendorsController } from './admin-vendors.controller';

@Module({
  controllers: [AdminVendorsController],
})
export class AdminModule {}
