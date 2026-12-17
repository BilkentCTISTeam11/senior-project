import { Module } from '@nestjs/common';
import { ConditionalModule } from '@nestjs/config';
import { CommerceModule } from './commerce/commerce.module';
import { ChatModule } from './ai/chat/chat.module';
import { AiModule } from './ai/ai.module';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { redactUrl } from './common/redact-url';
import { AdminModule } from './admin/admin.module';
import { AssetsModule } from './assets/assets.module';
import { CaptureEvidenceModule } from './capture-evidence/capture-evidence.module';
import { CaptureAiModule } from './capture-ai/capture-ai.module';
import { PhotoModelJobModule } from './photo-model/photo-model-job.module';
import { ProductCaptureModule } from './product-capture/product-capture.module';
import { ProductCaptureAiModule } from './product-capture/product-capture-ai.module';
import { AuditModule } from './audit/audit.module';
import { SettingsModule } from './settings/settings.module';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { ConfigLinesModule } from './config-lines/config-lines.module';
import { ModularSystemsModule } from './modular-systems/modular-systems.module';
import { StorageModule } from './storage/storage.module';
import { AppConfigModule } from './config/app-config.module';
import { AppConfigService } from './config/app-config.service';
import { EntitlementsModule } from './entitlements/entitlements.module';
import { GeoModule } from './geo/geo.module';
import { HealthModule } from './health/health.module';
import { MailModule } from './mail/mail.module';
import { MessagingModule } from './messaging/messaging.module';
import { ReviewsModule } from './reviews/reviews.module';
import { PlansModule } from './plans/plans.module';
import { PrismaModule } from './prisma/prisma.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { SharingModule } from './sharing/sharing.module';
import { RoomsModule } from './rooms/rooms.module';
import { BuildingsModule } from './buildings/buildings.module';
import { HomeDesignsModule } from './home-designs/home-designs.module';
import { HomeCaptureModule } from './homes/capture/home-capture.module';
import { HomeMergeModule } from './homes/merge/merge.module';
import { CaptureModule } from './capture/capture.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { UsersModule } from './users/users.module';
import { ProfessionalModule } from './professional/professional.module';
import { ProjectsModule } from './projects/projects.module';
import { PresentationsModule } from './projects/presentations.module';
import { QuoteRequestsModule } from './projects/quote-requests.module';
import { VendorModule } from './vendor/vendor.module';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          transport: config.isProduction
            ? undefined
            : { target: 'pino-pretty', options: { singleLine: true, colorize: true } },
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-iyz-signature-v3"]', 'req.body', 'req.raw.body'],
          serializers: {
            req: (req) => {
              const url = redactUrl(req.url);
              return { ...req, url, ...(url !== req.url ? { params: undefined, query: undefined } : {}) };
            },
          },
          autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
        },
      }),
    }),
    PrismaModule,
    AuditModule,
    SettingsModule,
    RateLimitModule,
    MailModule,
    GeoModule,
    StorageModule,
    EntitlementsModule,
    AiModule,
    ChatModule,
    // Guard order: Throttler (here) → JwtAuth → Roles (AuthModule) → Tenant (TenancyModule).
    AuthModule,
    TenancyModule,
    HealthModule,
    PlansModule,
    UsersModule,
    ProfessionalModule,
    ProjectsModule,
    PresentationsModule,
    QuoteRequestsModule,
    VendorModule,
    AdminModule,
    CatalogModule,
    ConditionalModule.registerWhen(CommerceModule, (env) => env.COMMERCE_ENABLED === 'on', { debug: false }),
    ConfigLinesModule,
    ModularSystemsModule,
    AssetsModule,
    CaptureEvidenceModule,
    CaptureAiModule,
    PhotoModelJobModule,
    ProductCaptureModule,
    ProductCaptureAiModule,
    RoomsModule,
    HomeCaptureModule,
    HomeMergeModule,
    BuildingsModule,
    HomeDesignsModule,
    CaptureModule,
    SharingModule,
    MessagingModule,
    ReviewsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
