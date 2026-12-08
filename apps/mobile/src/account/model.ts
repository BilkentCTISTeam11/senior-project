import type { Me, Plan } from '@keyif/api-client';

export function validateRegistration(name: string, email: string, password: string, consent: boolean) {
  return {
    name: name.trim().length >= 2,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()),
    password: password.length >= 8,
    consent,
  };
}

export function profileRows(role: Me['role'] | 'GUEST') {
  if (role === 'GUEST') return [] as const;
  return role === 'VENDOR_USER'
    ? ['settings', 'favorites', 'vendorStatus'] as const
    : role === 'END_USER'
      ? ['settings', 'plans', 'favorites'] as const
      : ['settings', 'favorites'] as const;
}

export function notificationsFor(me: Me | undefined, unread = 0) {
  if (!me) return [] as const;
  const items: { key: 'verify' | 'quota' | 'messages'; destination: '/profile' | '/plans' | '/messages'; used?: number; limit?: number; count?: number }[] = [];
  if (unread > 0) items.push({ key: 'messages', destination: '/messages', count: unread });
  if (!me.emailVerified) items.push({ key: 'verify', destination: '/profile' });
  if (me.role === 'END_USER' && me.entitlements.rooms.limit !== null &&
    me.entitlements.rooms.used >= me.entitlements.rooms.limit) {
    items.push({ key: 'quota', destination: '/plans', used: me.entitlements.rooms.used,
      limit: me.entitlements.rooms.limit });
  }
  return items;
}

export function planFeatureLines(plan: Plan, t: (key: string, values?: Record<string, unknown>) => string) {
  const quota = (value: number | null) => value === null ? t('plans.unlimited') : String(value);
  const counted = (key: string, value: number | null) => t(key, { count: value ?? 0, n: quota(value) });
  return [
    // S6: the design quota is a hidden limit equal to the room quota (one design per room); AI is on when the plan has credits.
    { ok: true, text: `${counted('plans.f.rooms', plan.roomQuota)} · ${counted('plans.f.designs', plan.roomQuota)}` },
    { ok: true, text: t('plans.f.configurator') },
    { ok: plan.captureEnabled, text: t('plans.f.capture') },
    { ok: plan.monthlyCredits > 0, text: t('plans.f.ai') },
    { ok: true, text: counted('plans.f.placements', plan.placementQuota) },
  ];
}

export function moreRows(role: Me['role'] | 'GUEST'): readonly ('account' | 'password' | 'language' | 'privacy' | 'signOut')[] {
  return role === 'VENDOR_USER' || role === 'ADMIN'
    ? ['account', 'password', 'language', 'privacy', 'signOut'] as const
    : [] as const;
}
