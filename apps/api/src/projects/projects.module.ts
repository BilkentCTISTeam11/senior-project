import { Module } from '@nestjs/common';
import { ExternalProductsController } from './external-products.controller';
import { ExternalProductsService } from './external-products.service';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { PresentationViews } from './presentation.views';
import { ClientsController, ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

/**
 * PRO-V1-2: clients and client projects (docs/tasks/pro/PRO-V1-2-client-projects.md). PRO-V1-5: the read side of presentations.
 * PRO-V1-8: the project's off-platform products. PRO-PENDING-FILE-DELETIONS: files that a deletion could not remove yet. */
@Module({
  controllers: [ClientsController, ProjectsController, ExternalProductsController],
  providers: [ProjectsService, PresentationViews, ExternalProductsService, PendingFileDeletionsService],
  exports: [ProjectsService, PresentationViews, PendingFileDeletionsService],
})
export class ProjectsModule {}
