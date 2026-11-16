import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ValidateIf } from 'class-validator';

/**
 * Keeps the value exactly as the client sent it. The global pipe runs with `enableImplicitConversion`, which would
 * otherwise turn `""` into 0, `true` into 1 and `true` into "true" before the validators look at it.
 */
export const Raw = (): PropertyDecorator => Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]);

/**
 * Optional but NOT nullable: absent (`undefined`) means "not provided", anything else, `null` included, must pass the
 * validators that follow. `@IsOptional()` would let `null` through to Prisma (500) or to `new Date(null)` (epoch).
 * Also carries `Raw()` so a string or boolean cannot be coerced into a number or string.
 */
export const OptionalNotNull = (): PropertyDecorator =>
  applyDecorators(ValidateIf((_object: unknown, value: unknown) => value !== undefined), Raw());
