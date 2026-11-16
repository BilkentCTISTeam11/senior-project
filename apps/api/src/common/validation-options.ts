import type { ValidationPipeOptions } from '@nestjs/common';

/**
 * The one global request-validation policy (main.ts, the e2e app helper, the DTO specs): unknown body keys are refused,
 * not ignored (CV3-05a5d: a client-sent price/estimate is a 400).
 */
export const STRICT_VALIDATION_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
};
