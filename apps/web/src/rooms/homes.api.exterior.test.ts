import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { ApiError } from '../api/client';
import { exteriorErrorKind, exteriorSupported, updateHomeExterior, type HomeDetail } from './homes.api';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: (...a: unknown[]) => apiMock(...a) }));
beforeEach(() => apiMock.mockReset());

const err = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'm', ...(details !== undefined ? { details } : {}) });

describe('updateHomeExterior (PATCH /homes/:id)', () => {
  it('sends the whole object with baseUpdatedAt and answers the home detail', async () => {
    apiMock.mockResolvedValue({ id: 'h' });
    const ex = { v: 1, roof: { type: 'HIP', scope: 'TOP' } } as const;
    await expect(updateHomeExterior('h1', ex, 't0')).resolves.toEqual({ id: 'h' });
    expect(apiMock).toHaveBeenCalledExactlyOnceWith('/homes/h1', { method: 'PATCH', body: { exterior: ex, baseUpdatedAt: 't0' } });
  });

  it('null clears (the key is sent, not left out)', async () => {
    apiMock.mockResolvedValue({});
    await updateHomeExterior('h1', null, 't0');
    expect(apiMock.mock.calls[0]![1].body).toEqual({ exterior: null, baseUpdatedAt: 't0' });
    expect('exterior' in apiMock.mock.calls[0]![1].body).toBe(true);
  });
});

describe('exteriorErrorKind', () => {
  it('maps what the API answers to what the card does', () => {
    expect(exteriorErrorKind(err(400, 'EXTERIOR_INVALID', { path: 'roof.pitchDeg', reason: 'too_big' }))).toEqual({ kind: 'invalid', path: 'roof.pitchDeg', reason: 'too_big' });
    expect(exteriorErrorKind(err(400, 'EXTERIOR_INVALID', { path: '', reason: 'EXTERIOR_TOO_LARGE' }))).toEqual({ kind: 'invalid', path: '', reason: 'EXTERIOR_TOO_LARGE' });
    expect(exteriorErrorKind(err(400, 'EXTERIOR_INVALID'))).toEqual({ kind: 'invalid', path: '', reason: '' });
    expect(exteriorErrorKind(err(409, 'HOME_CHANGED'))).toEqual({ kind: 'changed' });
    expect(exteriorErrorKind(err(404, 'NOT_FOUND'))).toEqual({ kind: 'other' });
    expect(exteriorErrorKind(err(500, 'INTERNAL'))).toEqual({ kind: 'other' });
    expect(exteriorErrorKind(new Error('network'))).toEqual({ kind: 'other' });
  });

  it('a 400 VALIDATION_FAILED that names `exterior` is an API that does not know the field; one that names something else is not', () => {
    expect(exteriorErrorKind(err(400, 'VALIDATION_FAILED', ['property exterior should not exist']))).toEqual({ kind: 'oldApi' });
    expect(exteriorErrorKind(err(400, 'VALIDATION_FAILED', ['name must be a string']))).toEqual({ kind: 'other' });
    expect(exteriorErrorKind(err(400, 'VALIDATION_FAILED'))).toEqual({ kind: 'other' });
  });
});

describe('exteriorSupported', () => {
  it('is the presence of the key: null (nothing chosen) counts, an absent key means an API without home-exterior@1', () => {
    expect(exteriorSupported({ exterior: null } as HomeDetail)).toBe(true);
    expect(exteriorSupported({ exterior: { v: 1 } } as HomeDetail)).toBe(true);
    expect(exteriorSupported({} as HomeDetail)).toBe(false);
  });
});
