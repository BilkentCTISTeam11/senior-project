import { Module } from '@nestjs/common';
import { AdminConfigLinesController, AdminConfigTemplatesController } from './admin-config-lines.controller';
import { ConfigLinesController } from './config-lines.controller';
import { ConfigLinesService } from './config-lines.service';

/** CV3-01b: configurable lines, template products and revisions (admin authoring, 01b-1; editor and share reads, 01b-2). */
@Module({
  controllers: [AdminConfigLinesController, AdminConfigTemplatesController, ConfigLinesController],
  providers: [ConfigLinesService],
  exports: [ConfigLinesService],
})
export class ConfigLinesModule {}
