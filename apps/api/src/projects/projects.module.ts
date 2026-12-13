import { Module } from '@nestjs/common';
import { ClientsController, ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

/** PRO-V1-2: clients and client projects (docs/tasks/pro/PRO-V1-2-client-projects.md). */
@Module({
  controllers: [ClientsController, ProjectsController],
  providers: [ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
