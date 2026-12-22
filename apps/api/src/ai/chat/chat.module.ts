import { Module } from '@nestjs/common';
import { CatalogModule } from '../../catalog/catalog.module';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { AiModule } from '../ai.module';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AnonymousChatController, ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatAccessService } from './chat-access.service';
import { ChatRouter } from './router';
import { RoomsModule } from '../../rooms/rooms.module';
import { ChatDesignTools } from './design-tools';
import { ChatTools } from './tools';
import { ChatDelegate } from './delegate';
import { ChatCommerceTools } from './commerce-tools';
import { ChatVisualSearch } from './visual-search';
import { ModularSystemsModule } from '../../modular-systems/modular-systems.module';

@Module({
  imports: [AiModule, CatalogModule, RateLimitModule, RoomsModule, ModularSystemsModule],
  controllers: [ChatController, AnonymousChatController],
  providers: [ChatService, ChatAccessService, ChatRouter, ChatTools, ChatDesignTools, ChatDelegate, ChatCommerceTools, ChatVisualSearch, AiUserThrottlerGuard],
})
export class ChatModule {}
