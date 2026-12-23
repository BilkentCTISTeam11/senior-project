import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SampleRequestsSweep } from './sample-requests.sweep';

describe('the hourly job of sample requests', () => {
  afterEach(() => vi.restoreAllMocks());

  it('goes on after a part that fails and logs the kind of error, never its text', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const secret = 'Örnek Sokak 5';
    const failures: unknown[] = [
      Object.assign(new Error(secret), { code: 'P2010', meta: { message: secret } }),
      new TypeError(secret),
      Object.assign(new Error(secret), { code: `${secret} 1` }),
      secret,
    ];
    const prisma = {
      sampleRequestPart: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce(failures.map((_, i) => ({ id: `p${i}` })))
          .mockResolvedValue([]),
      },
      sampleRequestAddress: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      $transaction: vi.fn(() => Promise.reject(failures.shift())),
    };
    const sweep = new SampleRequestsSweep(prisma as never, { isTest: true } as never);
    expect(await sweep.runOnce()).toMatchObject({ expired: 0, failed: 4 });
    const event = 'sample_requests.close_failed';
    expect(warn.mock.calls).toEqual([
      [{ event, code: 'P2010' }],
      [{ event, code: 'TypeError' }],
      [{ event, code: 'Error' }],
      [{ event, code: 'unknown' }],
    ]);
  });
});
