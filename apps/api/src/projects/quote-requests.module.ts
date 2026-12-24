import { Module } from '@nestjs/common';
import { HomeDesignsModule } from '../home-designs/home-designs.module';
import { ProfessionalModule } from '../professional/professional.module';
import { QuoteRequestsController } from './quote-requests.controller';
import { QuoteRequestsService } from './quote-requests.service';
import { SampleRequestsController } from './sample-requests.controller';
import { SampleRequestsService } from './sample-requests.service';
import { SampleRequestsSweep } from './sample-requests.sweep';

/**
 * PRO-V1-6: on top of HomeDesignsModule for the same reason as PresentationsModule (no module cycle with ProjectsModule).
 * PRO-V1-25: sample requests of a project; the vendor's side is in MessagingModule.
 */
@Module({
  imports: [HomeDesignsModule, ProfessionalModule],
  controllers: [QuoteRequestsController, SampleRequestsController],
  providers: [QuoteRequestsService, SampleRequestsService, SampleRequestsSweep],
})
export class QuoteRequestsModule {}
