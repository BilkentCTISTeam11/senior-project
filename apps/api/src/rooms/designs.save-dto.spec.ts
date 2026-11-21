import { ValidationPipe, type ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { STRICT_VALIDATION_OPTIONS } from '../common/validation-options';
import { CheckDesignDto, SaveDesignDto } from './designs.controller';

/**
 * CV3-05a5d (spec §5.5, §6, review m7): prices are never trusted from the client. The save and check bodies are validated
 * by the global strict pipe (`main.ts`: whitelist + forbidNonWhitelisted), so a client-sent `estimate` is refused, not
 * ignored and not stored. The same options constant as `main.ts` and the e2e app; the end-to-end twin is in `test/kitchen-runs.e2e.ts`.
 */
const pipe = new ValidationPipe(STRICT_VALIDATION_OPTIONS);
const run = (type: new () => object, body: unknown) =>
  pipe.transform(body, { type: 'body', metatype: type } as ArgumentMetadata);
const scene = { schemaVersion: 1, roomId: 'r', items: [] };
const estimate = { low: 1, mid: 2, high: 3, cardVersion: 'x', lines: [] };

describe('strict design bodies reject an estimate key', () => {
  it('accepts the documented save body', async () => {
    await expect(
      run(SaveDesignDto, { scene, baseVersion: 1, name: 'A', autosave: true }),
    ).resolves.toMatchObject({ baseVersion: 1 });
  });
  it.each([
    ['save', SaveDesignDto, { scene, baseVersion: 1, estimate }],
    ['save (price)', SaveDesignDto, { scene, baseVersion: 1, price: 100 }],
    ['save (cardVersion)', SaveDesignDto, { scene, baseVersion: 1, cardVersion: 'x' }],
    ['check', CheckDesignDto, { scene, estimate }],
  ])(
    'refuses %s with an extra estimate/price key (400, property named)',
    async (_name, type, body) => {
      const refusal = await run(type, body).then(
        () => null,
        (e: { status: number; getResponse(): { message: string[] } }) => e,
      );
      expect(refusal?.status).toBe(400);
      expect(refusal!.getResponse().message.join(' ')).toMatch(/property \w+ should not exist/);
    },
  );
});
