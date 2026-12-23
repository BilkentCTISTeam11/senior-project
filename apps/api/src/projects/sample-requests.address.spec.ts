import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { SampleRequestsService } from './sample-requests.service';

/**
 * PRO-V1-25 (section 6): the delivery address of a sample request is read in ONE function and written in ONE statement. This guard reads
 * the source, so a new use anywhere in the API has to be decided here on purpose.
 */
const SRC = join(__dirname, '..');
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.startsWith(`generated${sep}`))
  .map((f) => ({
    file: relative(SRC, join(SRC, f)).split(sep).join('/'),
    text: readFileSync(join(SRC, f), 'utf8'),
  }));
const uses = (pattern: RegExp) =>
  files
    .flatMap(({ file, text }) => [...text.matchAll(pattern)].map((m) => `${file}: ${m[0]}`))
    .sort();

describe('the delivery address of a sample request', () => {
  it('has one reader; everything else only counts or deletes', () => {
    expect(uses(/sampleRequestAddress\.\w+/g)).toEqual([
      'messaging/vendor-samples.service.ts: sampleRequestAddress.count',
      'messaging/vendor-samples.service.ts: sampleRequestAddress.findFirst',
      'projects/sample-requests.close.ts: sampleRequestAddress.deleteMany',
      'projects/sample-requests.sweep.ts: sampleRequestAddress.deleteMany',
    ]);
  });

  it('has one writer, a raw parameterised statement', () => {
    expect(uses(/sample_request_addresses/g)).toEqual([
      'projects/sample-requests.service.ts: sample_request_addresses',
    ]);
    const service = files.find((f) => f.file === 'projects/sample-requests.service.ts')!.text;
    expect(service).toMatch(/tx\.\$executeRaw`\s*INSERT INTO sample_request_addresses/);
  });

  it('is never pulled in through a part', () => {
    const relation = files.filter(({ text }) => /sample(RequestPart|Part|Request)\b/.test(text));
    expect(relation.length).toBeGreaterThan(3);
    for (const { file, text } of relation)
      expect(text, file).not.toMatch(/\baddress:\s*(true|\{\s*(select|include))/);
  });

  describe('an error of the send', () => {
    afterEach(() => vi.restoreAllMocks());
    const MARK = 'isaret-7Q2';

    it.each([
      [
        'validation',
        new Prisma.PrismaClientValidationError(`Invalid value: ${MARK}`, { clientVersion: 'test' }),
        'PrismaClientValidationError',
      ],
      [
        'database',
        new Prisma.PrismaClientKnownRequestError(`Failing row contains (${MARK})`, {
          code: 'P2010',
          clientVersion: 'test',
          meta: { message: MARK },
        }),
        'P2010',
      ],
      ['driver', Object.assign(new Error(MARK), { code: `${MARK} text`, detail: MARK }), 'Error'],
    ])('(%s) is replaced, and only its code is logged', async (_name, failure, code) => {
      const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const service = new SampleRequestsService(
        { $transaction: vi.fn().mockRejectedValue(failure) } as never,
        { get: () => true } as never,
        { assertUser: vi.fn() } as never,
        {} as never,
        {} as never,
      );
      const error: unknown = await service
        .send('user', 'project', { items: [], address: { city: MARK } } as never)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBe(failure);
      const e = error as Error;
      expect(`${e.message} ${e.stack} ${JSON.stringify(e)} ${String(e.cause)}`).not.toContain(MARK);
      expect(logged.mock.calls).toEqual([[{ event: 'sample_requests.send_failed', code }]]);
    });
  });
});
