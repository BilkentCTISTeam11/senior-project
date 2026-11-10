import { describe, expect, it, vi } from 'vitest';
import { Role, UserFeature, UserStatus } from '../generated/prisma/client';
import { DetectorAccountGate } from './detector-account-gate';
import { DetectorModelService } from './detector-model.service';

const base = { role: Role.END_USER, status: UserStatus.ACTIVE, suspendedUntil: null, deletedAt: null, features: [UserFeature.ROOM_DETECTOR] };
function gate(user: unknown, captureEnabled = true, activeConsents = 1) {
  const prisma = { user: { findUnique: vi.fn(async () => user) }, userConsent: { count: vi.fn(async () => activeConsents) }, detectorModel: { findFirst: vi.fn(async () => null) } };
  const entitlements = { forUser: vi.fn(async () => ({ captureEnabled })) };
  return { prisma, gate: new DetectorAccountGate(prisma as never, entitlements as never) };
}

describe('DetectorAccountGate', () => {
  it('allows a flagged, active customer with capture', async () => {
    expect(await gate(base).gate.isAllowed('u')).toBe(true);
  });
  it.each([
    ['unknown account', null],
    ['deleted', { ...base, deletedAt: new Date() }],
    ['vendor', { ...base, role: Role.VENDOR_USER }],
    ['suspended', { ...base, status: UserStatus.SUSPENDED }],
    ['no flag', { ...base, features: [] }],
  ])('refuses %s', async (_name, user) => {
    expect(await gate(user).gate.isAllowed('u')).toBe(false);
  });
  it('refuses a plan without capture; assertAllowed answers the caller\'s 404 code', async () => {
    const g = gate(base, false).gate;
    expect(await g.isAllowed('u')).toBe(false);
    await expect(g.assertAllowed('u', 'CROPS_DISABLED', 'm')).rejects.toMatchObject({ response: { code: 'CROPS_DISABLED' }, status: 404 });
  });
  it('refuses an account whose CAPTURE consent was withdrawn (no active row); only an active CAPTURE row counts', async () => {
    const g = gate(base, true, 0);
    expect(await g.gate.isAllowed('u')).toBe(false);
    expect(g.prisma.userConsent.count).toHaveBeenCalledWith({ where: { userId: 'u', type: 'CAPTURE', withdrawnAt: null } });
    expect(await gate(base, true, 1).gate.isAllowed('u')).toBe(true);
  });
  it('the model endpoint keeps its own codes: DETECTOR_DISABLED from the gate, DETECTOR_NONE without a model', async () => {
    const off = gate({ ...base, features: [] });
    const service = new DetectorModelService(off.prisma as never, off.gate, { enabled: true } as never);
    await expect(service.activeFor('u')).rejects.toMatchObject({ response: { code: 'DETECTOR_DISABLED' } });
    const on = gate(base);
    const none = new DetectorModelService(on.prisma as never, on.gate, { enabled: true } as never);
    await expect(none.activeFor('u')).rejects.toMatchObject({ response: { code: 'DETECTOR_NONE' } });
  });
});
