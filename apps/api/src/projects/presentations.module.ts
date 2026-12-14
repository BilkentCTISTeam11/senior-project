import { Module } from '@nestjs/common';
import { HomeDesignsModule } from '../home-designs/home-designs.module';
import { PresentationsController } from './presentations.controller';
import { PresentationsService } from './presentations.service';
import { ProjectsModule } from './projects.module';

/**
 * PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): publishing presentations and the client's answers. Its own module
 * because it reads a design set's cost (HomeDesignsModule → RoomsModule → UsersModule → ProjectsModule): ProjectsModule cannot
 * import that chain without a cycle, so this module sits on top of both.
 */
@Module({
  imports: [ProjectsModule, HomeDesignsModule],
  controllers: [PresentationsController],
  providers: [PresentationsService],
})
export class PresentationsModule {}
