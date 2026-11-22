import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { HomeDesignsService } from './home-designs.service';

const A = '11111111-1111-4111-8111-111111111111';
const config = { get: () => false };
const make = () => new HomeDesignsService({} as never, {} as never, {} as never, {} as never, config as never);
const p2002 = () => new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' });
const dto = { op: 'SET_FLOOR', value: { key: 'floor/x' }, target: { roomIds: [A] }, baseVersions: {} } as never;
const view = { homeDesignId: 's', op: 'SET_FLOOR', rooms: [], zonesKept: 0, unchanged: [], dryRun: false };

describe('apply: a member inserted by a racing path (P2002)', () => {
  it('plans again once and uses the live member instead of answering 5xx', async () => {
    const service = make();
    const once = vi.spyOn(service as never as { applyOnce: () => Promise<unknown> }, 'applyOnce').mockRejectedValueOnce(p2002()).mockResolvedValueOnce(view);
    await expect(service.apply('u', 's', dto)).resolves.toEqual(view);
    expect(once).toHaveBeenCalledTimes(2);
  });

  it('a second P2002 is not swallowed, and other errors are not retried', async () => {
    const service = make();
    const once = vi.spyOn(service as never as { applyOnce: () => Promise<unknown> }, 'applyOnce').mockRejectedValue(p2002());
    await expect(service.apply('u', 's', dto)).rejects.toMatchObject({ code: 'P2002' });
    expect(once).toHaveBeenCalledTimes(2);
    once.mockReset().mockRejectedValue(new Error('boom'));
    await expect(service.apply('u', 's', dto)).rejects.toThrow('boom');
    expect(once).toHaveBeenCalledTimes(1);
  });
});
