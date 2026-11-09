import { Module } from '@nestjs/common';
import { CatalogModule } from '../../catalog/catalog.module';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { AiModule } from '../ai.module';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AnonymousChatController, ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatCreditsService } from './credits.service';
import { ChatRouter } from './router';
import { ChatTools } from './tools';

@Module({
  imports: [AiModule, CatalogModule, RateLimitModule],
  controllers: [ChatController, AnonymousChatController],
  providers: [ChatService, ChatCreditsService, ChatRouter, ChatTools, AiUserThrottlerGuard],
})
export class ChatModule {}
