import type { Me, Plan } from '@keyif/api-client';
import { notificationsFor, planFeatureLines, profileRows, validateRegistration } from '../account/model';
import i18n from '../i18n';

it('requires a valid name, e-mail, long password and privacy consent', () => {
  expect(validateRegistration('A', 'bad', 'short', false)).toEqual({ name: false, email: false, password: false, consent: false });
  expect(Object.values(validateRegistration('Ada', 'ada@test.local', 'password123', true)).every(Boolean)).toBe(true);
});

it('shows exactly the plan capabilities and disabled features', () => {
  const plan = { roomQuota: null, placementQuota: 3, captureEnabled: false, monthlyCredits: 20 } as Plan;
  const lines = planFeatureLines(plan, (key, values) => `${key}:${JSON.stringify(values ?? {})}`);
  expect(lines).toHaveLength(5);
  expect(lines.map((line) => line.ok)).toEqual([true, true, false, true, true]);
  expect(lines[0]?.text).toContain('plans.unlimited');
  expect(planFeatureLines({ ...plan, monthlyCredits: 0 }, (key) => key)[3]?.ok).toBe(false);
});

it.each([
  [1, '1 home or single room (up to 30 rooms per home) · 1 design', '1 placement per design', '1 ev ya da tek oda (ev başına 30 odaya kadar) · 1 tasarım', 'Tasarım başına 1 ürün'],
  [2, '2 homes or single rooms (up to 30 rooms per home) · 2 designs', '2 placements per design', '2 ev ya da tek oda (ev başına 30 odaya kadar) · 2 tasarım', 'Tasarım başına 2 ürün'],
  [0, '0 homes or single rooms (up to 30 rooms per home) · 0 designs', '0 placements per design', '0 ev ya da tek oda (ev başına 30 odaya kadar) · 0 tasarım', 'Tasarım başına 0 ürün'],
  // CV2-16c2: the free plan's new default (default ceiling spots do not count toward it).
  [50, '50 homes or single rooms (up to 30 rooms per home) · 50 designs', '50 placements per design', '50 ev ya da tek oda (ev başına 30 odaya kadar) · 50 tasarım', 'Tasarım başına 50 ürün'],
  [null, 'Unlimited homes or single rooms (up to 30 rooms per home) · Unlimited designs', 'Unlimited placements per design', 'Sınırsız ev ya da tek oda (ev başına 30 odaya kadar) · Sınırsız tasarım', 'Tasarım başına Sınırsız ürün'],
] as const)('formats plan quotas of %s in English and Turkish', (quota, english, placements, turkish, products) => {
  const plan = { roomQuota: quota, placementQuota: quota, captureEnabled: false, monthlyCredits: 20 } as Plan;
  const en = planFeatureLines(plan, i18n.getFixedT('en'));
  const tr = planFeatureLines(plan, i18n.getFixedT('tr'));
  expect(en[0]?.text).toBe(english);
  expect(en[4]?.text).toBe(placements);
  expect(tr[0]?.text).toBe(turkish);
  expect(tr[4]?.text).toBe(products);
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
