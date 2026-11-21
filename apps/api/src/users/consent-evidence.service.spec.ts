import { describe, expect, it, vi } from 'vitest';
import { ConsentEvidenceService, hashUserId } from './consent-evidence.service';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const config = { consentEvidenceKeys: { current: { id: 'abcd1234', key: 'k'.repeat(40) }, previous: { id: '1234abcd', key: 'p'.repeat(40) } } };

describe('consent evidence', () => {
  it('hashes the user id with HMAC-SHA256 (hex, keyed, stable)', () => {
    const a = hashUserId('key-one-key-one-key-one-key-one-0', USER);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashUserId('key-one-key-one-key-one-key-one-0', USER)).toBe(a);
    expect(hashUserId('key-two-key-two-key-two-key-two-0', USER)).not.toBe(a);
    expect(a).not.toContain(USER);
  });

  it('writes only the pseudonymous hash and the event fields, never the user id', async () => {
    const create = vi.fn(async (args: unknown) => args);
    const service = new ConsentEvidenceService({ consentEvidence: { create } } as never, config as never);
    await service.record({ userId: USER, event: 'account_deleted', locale: 'tr' });
    const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data).toEqual({ userHash: hashUserId(config.consentEvidenceKeys.current.key, USER), keyId: 'abcd1234', event: 'account_deleted', type: null, version: null, textSha256: null, locale: 'tr' });
    expect(JSON.stringify(data)).not.toContain(USER);
  });

  it('finds rows by the current and the previous key after a rotation, and writes only with the current one', () => {
    const service = new ConsentEvidenceService({} as never, config as never);
    expect(service.userHashes(USER)).toEqual([hashUserId('k'.repeat(40), USER), hashUserId('p'.repeat(40), USER)]);
    expect(service.userHash(USER)).toBe(service.userHashes(USER)[0]);
    const alone = new ConsentEvidenceService({} as never, { consentEvidenceKeys: { current: config.consentEvidenceKeys.current, previous: null } } as never);
    expect(alone.userHashes(USER)).toHaveLength(1);
  });
});
