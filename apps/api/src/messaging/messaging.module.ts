import { Module } from '@nestjs/common';
import { ProfessionalModule } from '../professional/professional.module';
import { RoomsModule } from '../rooms/rooms.module';
import { InquiriesController, VendorInquiriesController } from './messaging.controller';
import { MessagingService } from './messaging.service';
import { VendorInboxController } from './vendor-inbox.controller';
import { VendorInboxService } from './vendor-inbox.service';

@Module({
  imports: [RoomsModule, ProfessionalModule],
  controllers: [InquiriesController, VendorInquiriesController, VendorInboxController],
  providers: [MessagingService, VendorInboxService],
})
export class MessagingModule {}
