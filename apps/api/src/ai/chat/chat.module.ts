import { Module } from '@nestjs/common';
import { CatalogModule } from '../../catalog/catalog.module';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { AiModule } from '../ai.module';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AnonymousChatController, ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatCreditsService } from './credits.service';
import { ChatRouter } from './router';
import { RoomsModule } from '../../rooms/rooms.module';
import { ChatDesignTools } from './design-tools';
import { ChatTools } from './tools';
import { ChatDelegate } from './delegate';

@Module({
  imports: [AiModule, CatalogModule, RateLimitModule, RoomsModule],
  controllers: [ChatController, AnonymousChatController],
  providers: [ChatService, ChatCreditsService, ChatRouter, ChatTools, ChatDesignTools, ChatDelegate, AiUserThrottlerGuard],
})
export class ChatModule {}
