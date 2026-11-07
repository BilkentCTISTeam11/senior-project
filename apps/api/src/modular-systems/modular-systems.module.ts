import { Module } from '@nestjs/common';
import { AdminModularSystemsController } from './admin-modular-systems.controller';
import { ModularSystemsController } from './modular-systems.controller';
import { ModularSystemsService } from './modular-systems.service';

/** MOD-1b: modular systems (admin authoring, the configurator's reads). The scene catalogue provider lives in rooms. */
@Module({
  controllers: [AdminModularSystemsController, ModularSystemsController],
  providers: [ModularSystemsService],
  exports: [ModularSystemsService],
})
export class ModularSystemsModule {}
