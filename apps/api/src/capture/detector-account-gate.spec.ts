import { describe, expect, it, vi } from 'vitest';
import { Role, UserFeature, UserStatus } from '../generated/prisma/client';
import { DetectorAccountGate } from './detector-account-gate';
import { DetectorModelService, hasCapability } from './detector-model.service';

const base = { role: Role.END_USER, status: UserStatus.ACTIVE, suspendedUntil: null, deletedAt: null, features: [UserFeature.ROOM_DETECTOR] };
function gate(user: unknown, captureEnabled = true, activeConsents = 1, current: Record<string, boolean> = { DETECTOR: true, OBJECT_PHOTOS: true, OBJECT_PHOTOS_GEN: true }) {
  const prisma = { user: { findUnique: vi.fn(async () => user) }, userConsent: { count: vi.fn(async () => activeConsents) }, detectorModel: { findFirst: vi.fn(async () => null) } };
  const entitlements = { forUser: vi.fn(async () => ({ captureEnabled })) };
  const consents = { allows: vi.fn(async (_u: string, type: string) => current[type] === true), required: vi.fn(() => 1) };
  return { prisma, consents, gate: new DetectorAccountGate(prisma as never, entitlements as never, consents as never) };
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
  describe('consents (M9-3b)', () => {
    it('isFlagged looks only at the account (no plan, no CAPTURE consent)', async () => {
      const g = gate(base, false, 0);
      expect(await g.gate.isFlagged('u')).toBe(true);
      expect(g.prisma.userConsent.count).not.toHaveBeenCalled();
      expect(await gate({ ...base, features: [] }).gate.isFlagged('u')).toBe(false);
    });
    it.each([
      ['DETECTOR', 'DETECTOR_CONSENT_REQUIRED'],
      ['OBJECT_PHOTOS', 'CROPS_CONSENT_REQUIRED'],
      ['OBJECT_PHOTOS_GEN', 'GEN_CONSENT_REQUIRED'],
    ] as const)('%s missing is a 403 %s with the required version', async (type, code) => {
      const g = gate(base, true, 1, { DETECTOR: true, OBJECT_PHOTOS: true, OBJECT_PHOTOS_GEN: true, [type]: false });
      await expect(g.gate.assertConsent('u', type)).rejects.toMatchObject({ status: 403, response: { code, details: { type, requiredVersion: 1 } } });
      expect(g.consents.allows).toHaveBeenCalledWith('u', type);
    });
    it('the model endpoint needs no CAPTURE row (chicken-and-egg with the first room POST); the crop path still does', async () => {
      const g = gate(base, true, 0);
      expect(await g.gate.isAllowed('u', { captureConsent: false })).toBe(true);
      expect(await g.gate.isAllowed('u')).toBe(false);
      const service = new DetectorModelService(g.prisma as never, g.gate, { enabled: true } as never);
      await expect(service.activeFor('u')).rejects.toMatchObject({ status: 404, response: { code: 'DETECTOR_NONE' } });
    });
    it('the whole chain must be current: GEN under a withdrawn DETECTOR or OBJECT_PHOTOS is refused, naming the first missing link', async () => {
      const g = gate(base, true, 1, { DETECTOR: false, OBJECT_PHOTOS: true, OBJECT_PHOTOS_GEN: true });
      await expect(g.gate.assertConsent('u', 'OBJECT_PHOTOS_GEN')).rejects.toMatchObject({ status: 403, response: { code: 'DETECTOR_CONSENT_REQUIRED' } });
      await expect(g.gate.assertConsent('u', 'OBJECT_PHOTOS')).rejects.toMatchObject({ response: { code: 'DETECTOR_CONSENT_REQUIRED' } });
      const photos = gate(base, true, 1, { DETECTOR: true, OBJECT_PHOTOS: false, OBJECT_PHOTOS_GEN: true });
      await expect(photos.gate.assertConsent('u', 'OBJECT_PHOTOS_GEN')).rejects.toMatchObject({ response: { code: 'CROPS_CONSENT_REQUIRED' } });
      await expect(photos.gate.assertConsent('u', 'DETECTOR')).resolves.toBeUndefined();
    });
    it('a current consent passes', async () => {
      await expect(gate(base).gate.assertConsent('u', 'DETECTOR')).resolves.toBeUndefined();
    });
    it('the model endpoint: the flag 404 first, then the DETECTOR 403, and a consenting account reaches DETECTOR_NONE', async () => {
      const off = gate({ ...base, features: [] }, true, 1, { DETECTOR: false });
      await expect(new DetectorModelService(off.prisma as never, off.gate, { enabled: true } as never).activeFor('u')).rejects.toMatchObject({ status: 404, response: { code: 'DETECTOR_DISABLED' } });
      const noConsent = gate(base, true, 1, { DETECTOR: false });
      await expect(new DetectorModelService(noConsent.prisma as never, noConsent.gate, { enabled: true } as never).activeFor('u')).rejects.toMatchObject({ status: 403, response: { code: 'DETECTOR_CONSENT_REQUIRED' } });
      expect(noConsent.prisma.detectorModel.findFirst).not.toHaveBeenCalled();
    });
  });
});

describe('M9-1g capability marker', () => {
  const row = (computeUnits: string | null) => ({ version: 'v', sha256: 'a'.repeat(64), bytes: 1, classOrderSha256: 'b'.repeat(64), storageKey: 'models/detector/v.aar', computeUnits });
  const service = (computeUnits: string | null) => {
    const g = gate(base);
    g.prisma.detectorModel.findFirst = vi.fn(async () => row(computeUnits)) as never;
    return new DetectorModelService(g.prisma as never, g.gate, { enabled: true, presignGet: vi.fn(async () => 'https://x.test/v.aar?sig') } as never);
  };
  it('parses the marker as a short comma-separated token list', () => {
    expect(hasCapability('computeUnits', 'computeUnits')).toBe(true);
    expect(hasCapability('a, computeUnits ,b', 'computeUnits')).toBe(true);
    for (const caps of [undefined, '', 'compute', 'computeUnitsX', 'computeunits', `${'a,'.repeat(100)}computeUnits`]) expect(hasCapability(caps, 'computeUnits'), String(caps)).toBe(false);
  });
  it('a model with computeUnits is DETECTOR_NONE without the marker and served with it; a NULL row is served either way', async () => {
    await expect(service('cpuAndGPU').activeFor('u')).rejects.toMatchObject({ status: 404, response: { code: 'DETECTOR_NONE' } });
    await expect(service('cpuAndGPU').activeFor('u', 'other')).rejects.toMatchObject({ response: { code: 'DETECTOR_NONE' } });
    await expect(service('cpuAndGPU').activeFor('u', 'computeUnits')).resolves.toMatchObject({ version: 'v', computeUnits: 'cpuAndGPU' });
    const plain = await service(null).activeFor('u');
    expect(plain).not.toHaveProperty('computeUnits');
    await expect(service(null).activeFor('u', 'computeUnits')).resolves.toMatchObject({ version: 'v' });
  });
});
