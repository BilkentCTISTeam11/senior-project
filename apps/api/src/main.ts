import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureBodyParsers } from './body-parsers';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { AppConfigService } from './config/app-config.service';
import { buildOpenApiDocument, configureRouting } from './openapi';

async function bootstrap(): Promise<void> {
  // Body parsing is configured explicitly (configureBodyParsers): 100 kB, the design save routes 192 kB.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
  app.useLogger(app.get(Logger));

  const config = app.get(AppConfigService);
  app.get(Logger).log(`Catalogue enrichment model: ${config.aiEnrich.model}`);

  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cookieParser());
  configureBodyParsers(app);
  app.enableCors({ origin: config.corsOrigins, credentials: true });
  app.enableShutdownHooks();

  configureRouting(app);
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const document = buildOpenApiDocument(app);
  SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });

  await app.listen(config.port, '0.0.0.0');
  app.get(Logger).log(`API listening on ${config.publicUrl} (docs at /docs)`);
}

void bootstrap();
