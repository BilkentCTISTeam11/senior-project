import type { Me, Plan } from '@keyif/api-client';
import { notificationsFor, planFeatureLines, profileRows, validateRegistration } from '../account/model';
import i18n from '../i18n';

it('requires a valid name, e-mail, long password and privacy consent', () => {
  expect(validateRegistration('A', 'bad', 'short', false)).toEqual({ name: false, email: false, password: false, consent: false });
  expect(Object.values(validateRegistration('Ada', 'ada@test.local', 'password123', true)).every(Boolean)).toBe(true);
});

it('shows credits, room and placement limits, permitted modes and capture eligibility', () => {
  const plan = {
    roomQuota: 3, placementQuota: 10, placementTotalQuota: 30, captureEnabled: false,
    monthlyCredits: 20, modes: ['fast', 'auto'],
  } as Plan;
  expect(planFeatureLines(plan, i18n.getFixedT('en'), 'en')).toEqual([
    { ok: true, text: '20 credits per month' },
    { ok: true, text: 'Room limit: 3' },
    { ok: true, text: 'Placements per room: 10' },
    { ok: true, text: 'Total placements: 30' },
    { ok: true, text: 'AI modes: Fast, Automatic' },
    { ok: false, text: 'LiDAR room scanning' },
  ]);
});

it.each([
  [1, '1', '1'],
  [0, '0', '0'],
  [null, 'Unlimited', 'Sınırsız'],
] as const)('formats plan limits of %s in English and Turkish', (quota, enLimit, trLimit) => {
  const plan = {
    roomQuota: quota, placementQuota: quota, placementTotalQuota: quota,
    captureEnabled: false, monthlyCredits: 20, modes: ['auto'],
  } as Plan;
  const en = planFeatureLines(plan, i18n.getFixedT('en'), 'en');
  const tr = planFeatureLines(plan, i18n.getFixedT('tr'), 'tr');
  expect(en[1]?.text).toBe(`Room limit: ${enLimit}`);
  expect(en[2]?.text).toBe(`Placements per room: ${enLimit}`);
  expect(tr[1]?.text).toBe(`Oda limiti: ${trLimit}`);
  expect(tr[3]?.text).toBe(`Toplam yerleşim: ${trLimit}`);
});

it('derives only actionable notifications from account state', () => {
  const me = { emailVerified: false, role: 'END_USER', entitlements: { rooms: { used: 1, limit: 1 } } } as Me;
  expect(notificationsFor(me)).toEqual([
    { key: 'verify', destination: '/profile' },
    { key: 'quota', destination: '/plans', used: 1, limit: 1 },
  ]);
  expect(notificationsFor({ ...me, emailVerified: true, entitlements: { ...me.entitlements, rooms: { used: 0, limit: 1 } } })).toEqual([]);
});

it('provides only working profile rows for each role', () => {
  expect(profileRows('GUEST')).toEqual([]);
  expect(profileRows('END_USER')).toEqual(['settings', 'plans', 'favorites']);
  expect(profileRows('VENDOR_USER')).toEqual(['settings', 'favorites', 'vendorStatus']);
  expect(profileRows('VENDOR_USER')).not.toContain('plans');
  expect(profileRows('ADMIN')).toEqual(['settings', 'favorites']);
});
