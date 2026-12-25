import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ProfessionalController } from './professional.controller';
import { ProfessionalService } from './professional.service';

/** PRO-V1-1: the verified professional profile. ProfessionalService is the one gate for badge, label and trade prices. */
@Module({
  imports: [ProjectsModule], // GENEL-21: the files that a deletion could not remove yet
  controllers: [ProfessionalController],
  providers: [ProfessionalService],
  exports: [ProfessionalService],
})
export class ProfessionalModule {}
