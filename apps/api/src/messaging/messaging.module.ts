import { Module } from '@nestjs/common';
import { ProfessionalModule } from '../professional/professional.module';
import { RoomsModule } from '../rooms/rooms.module';
import { InquiriesController, VendorInquiriesController } from './messaging.controller';
import { MessagingService } from './messaging.service';
import { VendorInboxController } from './vendor-inbox.controller';
import { VendorInboxService } from './vendor-inbox.service';
import { VendorSamplesController } from './vendor-samples.controller';
import { VendorSamplesService } from './vendor-samples.service';

@Module({
  imports: [RoomsModule, ProfessionalModule],
  controllers: [InquiriesController, VendorInquiriesController, VendorInboxController, VendorSamplesController],
  providers: [MessagingService, VendorInboxService, VendorSamplesService],
})
export class MessagingModule {}
