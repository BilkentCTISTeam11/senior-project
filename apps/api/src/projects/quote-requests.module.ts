import { Module } from '@nestjs/common';
import { HomeDesignsModule } from '../home-designs/home-designs.module';
import { ProfessionalModule } from '../professional/professional.module';
import { QuoteRequestsController } from './quote-requests.controller';
import { QuoteRequestsService } from './quote-requests.service';

/** PRO-V1-6: on top of HomeDesignsModule for the same reason as PresentationsModule (no module cycle with ProjectsModule). */
@Module({
  imports: [HomeDesignsModule, ProfessionalModule],
  controllers: [QuoteRequestsController],
  providers: [QuoteRequestsService],
})
export class QuoteRequestsModule {}
