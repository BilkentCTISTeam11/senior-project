import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { CapturePrecheckStore } from './precheck-store';

/** OC-08c: what the store asks the database for (the SQL itself needs a database). */
describe('CapturePrecheckStore', () => {
  it('the day\'s count is this vendor\'s capture-precheck ledger rows since the given time that carry a cost', async () => {
    const count = vi.fn(async () => 7);
    const store = new CapturePrecheckStore({ aiCall: { count } } as unknown as PrismaService);
    const since = new Date('2026-11-14T00:00:00.000Z');
    expect(await store.callsSince('vendor-1', since)).toBe(7);
    // A row without a cost was never billed (nothing was sent): it does not use up the day.
    expect(count).toHaveBeenCalledWith({ where: { vendorId: 'vendor-1', feature: 'capture-precheck', createdAt: { gte: since }, costMicroUsd: { not: null } } });
  });

  it('stores what the model read, complexity and reflectivity included, and returns only the columns the projection reads', async () => {
    const create = vi.fn(async (args: { data: Record<string, unknown>; select: Record<string, boolean> }) => ({ id: 'row-1', createdAt: new Date(0), ...args.data }));
    const store = new CapturePrecheckStore({ capturePrecheck: { create } } as unknown as PrismaService);
    await store.insert({
      productId: 'p', vendorId: 'v', requestedById: 'u', source: 'PHOTOS', promptVersion: 'precheck-v2', model: 'm', aiCallId: 'c', operationId: 'precheck-x',
      answer: { route: 'SCAN', complexity: 'SIMPLE', reflective: 'PARTS', blockers: [], frontal: true, frontRatio: 1.2, conditions: ['MORE_LIGHT'], photoSlots: ['FRONT', null] },
    });
    const { data, select } = create.mock.calls[0]![0];
    expect(data).toMatchObject({ productId: 'p', vendorId: 'v', requestedById: 'u', route: 'SCAN', complexity: 'SIMPLE', reflective: 'PARTS', frontRatio: 1.2, photoSlots: ['FRONT', null] });
    for (const hidden of ['model', 'aiCallId', 'operationId', 'promptVersion', 'vendorId', 'requestedById']) expect(select).not.toHaveProperty(hidden);
  });

  it('the latest row of a product is the newest by time, then id', async () => {
    const findFirst = vi.fn(async () => null);
    const store = new CapturePrecheckStore({ capturePrecheck: { findFirst } } as unknown as PrismaService);
    expect(await store.latest('p')).toBeNull();
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { productId: 'p' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
  });

  it('OC-09 A3: the admin history is one product\'s rows, newest first, bounded, with the model and prompt but no ledger id', async () => {
    const findMany = vi.fn(async (_args: { where: unknown; orderBy: unknown; take: number; select: Record<string, boolean> }) => []);
    const store = new CapturePrecheckStore({ capturePrecheck: { findMany } } as unknown as PrismaService);
    expect(await store.list('p', 20)).toEqual([]);
    const { where, orderBy, take, select } = findMany.mock.calls[0]![0];
    expect({ where, orderBy, take }).toEqual({ where: { productId: 'p' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 });
    expect(select).toMatchObject({ promptVersion: true, model: true });
    for (const hidden of ['aiCallId', 'operationId', 'vendorId', 'requestedById']) expect(select).not.toHaveProperty(hidden);
  });

  it('OC-09 A3: the vendor\'s read of the latest pre-check still selects neither the model nor the prompt version', async () => {
    const findFirst = vi.fn(async (_args: { select: Record<string, boolean> }) => null);
    await new CapturePrecheckStore({ capturePrecheck: { findFirst } } as unknown as PrismaService).latest('p');
    for (const hidden of ['model', 'promptVersion']) expect(findFirst.mock.calls[0]![0].select).not.toHaveProperty(hidden);
  });
});
