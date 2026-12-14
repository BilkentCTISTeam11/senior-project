import { Module } from '@nestjs/common';
import { PresentationViews } from './presentation.views';
import { ClientsController, ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

/** PRO-V1-2: clients and client projects (docs/tasks/pro/PRO-V1-2-client-projects.md). PRO-V1-5: the read side of presentations. */
@Module({
  controllers: [ClientsController, ProjectsController],
  providers: [ProjectsService, PresentationViews],
  exports: [ProjectsService, PresentationViews],
})
export class ProjectsModule {}
