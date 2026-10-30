import { Module } from '@nestjs/common';
import { AdminConfigLinesController, AdminConfigTemplatesController } from './admin-config-lines.controller';
import { ConfigLinesService } from './config-lines.service';

/** CV3-01b: configurable lines, template products and revisions (admin authoring; the reads arrive with 01b-2). */
@Module({
  controllers: [AdminConfigLinesController, AdminConfigTemplatesController],
  providers: [ConfigLinesService],
  exports: [ConfigLinesService],
})
export class ConfigLinesModule {}
