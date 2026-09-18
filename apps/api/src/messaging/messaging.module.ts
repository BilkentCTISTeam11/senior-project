import { Module } from '@nestjs/common';
import { RoomsModule } from '../rooms/rooms.module';
import { InquiriesController, VendorInquiriesController } from './messaging.controller';
import { MessagingService } from './messaging.service';

@Module({
  imports: [RoomsModule],
  controllers: [InquiriesController, VendorInquiriesController],
  providers: [MessagingService],
})
export class MessagingModule {}
