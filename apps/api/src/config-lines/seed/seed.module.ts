import { Module } from '@nestjs/common';
import { AuditModule } from '../../audit/audit.module';
import { AppConfigModule } from '../../config/app-config.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { ConfigLinesModule } from '../config-lines.module';

/**
 * CV3-02c: the smallest application context the line seed needs: the real `ConfigLinesService` with its Prisma, audit
 * and config providers, so the seed's writes are audited, feasibility-checked and pass the same DB triggers as the
 * admin API. No HTTP server, queue, Redis or storage client.
 */
@Module({ imports: [AppConfigModule, PrismaModule, AuditModule, ConfigLinesModule] })
export class ConfigLineSeedModule {}
