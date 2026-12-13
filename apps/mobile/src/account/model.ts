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

export function planName(plan: Pick<Plan, 'code' | 'name'>, t: (key: string, options: { defaultValue: string }) => string) {
  return t(`planNames.${plan.code}`, { defaultValue: plan.name });
}

export function planFeatureLines(plan: Plan, t: (key: string, values?: Record<string, unknown>) => string, locale?: string) {
  const quota = (value: number | null) => value === null ? t('plans.unlimited') : value.toLocaleString(locale);
  return [
    { ok: true, text: t('plans.f.credits', { n: quota(plan.monthlyCredits) }) },
    { ok: true, text: t('plans.f.rooms', { n: quota(plan.roomQuota) }) },
    { ok: true, text: t('plans.f.placements', { n: quota(plan.placementQuota) }) },
    { ok: true, text: t('plans.f.totalPlacements', { n: quota(plan.placementTotalQuota) }) },
    { ok: true, text: t('plans.f.modes', { modes: plan.modes.map((mode) => t(`plans.mode.${mode}`)).join(', ') }) },
    { ok: plan.captureEnabled, text: t('plans.f.capture') },
  ];
}

export function moreRows(role: Me['role'] | 'GUEST'): readonly ('account' | 'password' | 'language' | 'privacy' | 'signOut')[] {
  return role === 'VENDOR_USER' || role === 'ADMIN'
    ? ['account', 'password', 'language', 'privacy', 'signOut'] as const
    : [] as const;
}
