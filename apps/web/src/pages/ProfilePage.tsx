import {
  Bell,
  CreditCard,
  Heart,
  LifeBuoy,
  LogOut,
  MessageSquare,
  RotateCcw,
  Settings,
  Shield,
  Store,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useLogout, useMe } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { ListGroup, ListRow } from '../components/ui/ListRow';
import { ONBOARDING_DISMISSED_KEY } from '../rooms/RoomsOnboarding';

/**
 * Screen 18 — Profile [FR-ACC-11]. Every entry leads to a working destination or is absent
 * (NFR-USE-08): favourites, reviews and notifications are Second Increment, so they are not rendered yet.
 * Guests see sign-in and support entries only.
 */
export function ProfilePage() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();

  if (!principal) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t('nav.profile')}</h1>
        <Card className="p-4">
          <p className="text-ink-700">{t('auth.signInHint')}</p>
          <div className="mt-4 flex gap-3">
            <Link
              to="/login"
              state={{ returnTo: '/profile' }}
              className="flex h-11 flex-1 items-center justify-center rounded-xl bg-ink-950 font-semibold text-ink-50"
            >
              {t('auth.signIn')}
            </Link>
            <Link
              to="/register"
              className="flex h-11 flex-1 items-center justify-center rounded-xl border border-ink-300 font-semibold"
            >
              {t('auth.register')}
            </Link>
          </div>
        </Card>
        <SectionLabel>{t('profile.support')}</SectionLabel>
        <ListGroup>
          <ListRow icon={<LifeBuoy className="size-4" />} title={t('profile.help')} to="/support" />
        </ListGroup>
      </div>
    );
  }

  const data = me.data;
  const ent = data?.entitlements;
  const isVendor = principal.role === 'VENDOR_USER';

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex items-center gap-4">
        <div className="flex size-16 items-center justify-center rounded-full bg-ink-100 text-xl font-semibold text-ink-700">
          {(data?.name ?? principal.email).slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{data?.name ?? '…'}</h1>
          <p className="truncate text-sm text-ink-500">{principal.email}</p>
          {ent && (
            <p className="text-sm text-ink-700">
              {ent.plan.name} ·{' '}
              {t('profile.roomsUsed', { used: ent.rooms.used, limit: ent.rooms.limit ?? '∞' })}
            </p>
          )}
        </div>
      </div>

      {data && !data.emailVerified && <Alert tone="warning">{t('profile.verifyPending')}</Alert>}

      <div className="grid grid-cols-2 gap-3">
        <Link
          to="/messages"
          className="rounded-card border border-ink-200 bg-white p-4 hover:bg-ink-50"
        >
          <MessageSquare className="size-5 text-ink-700" aria-hidden />
          <p className="mt-2 font-semibold">{t('nav.messages')}</p>
        </Link>
        <div className="rounded-card border border-ink-200 bg-white p-4 opacity-60">
          <Bell className="size-5 text-ink-700" aria-hidden />
          <p className="mt-2 font-semibold">{t('profile.notifications')}</p>
          <p className="text-xs text-ink-500">{t('common.comingSoon')}</p>
        </div>
      </div>

      <SectionLabel>{t('profile.account')}</SectionLabel>
      <ListGroup>
        <ListRow
          icon={<CreditCard className="size-4" />}
          title={t('profile.plan')}
          meta={ent?.plan.name}
          to="/plans"
        />
        <ListRow
          icon={<Settings className="size-4" />}
          title={t('profile.settings')}
          meta={t('profile.settingsMeta')}
          to="/settings"
        />
        <ListRow icon={<Shield className="size-4" />} title={t('profile.privacy')} to="/privacy" />
      </ListGroup>

      <SectionLabel>{t('profile.myContent')}</SectionLabel>
      <ListGroup>
        <ListRow
          icon={<Heart className="size-4" />}
          title={t('nav.rooms')}
          meta={ent ? `${ent.rooms.used}` : undefined}
          to="/rooms"
        />
        <ListRow
          icon={<RotateCcw className="size-4" />}
          title={t('rooms.onboarding.reopen')}
          onClick={() => {
            sessionStorage.removeItem(ONBOARDING_DISMISSED_KEY);
            navigate('/rooms/new', { state: { showOnboarding: true } });
          }}
        />
      </ListGroup>

      {isVendor && (
        <>
          <SectionLabel>{t('profile.vendorSection')}</SectionLabel>
          <ListGroup>
            <ListRow
              icon={<Store className="size-4" />}
              title={t('nav.vendorPortal')}
              meta={data?.vendor?.status}
              to="/vendor"
            />
          </ListGroup>
        </>
      )}

      <SectionLabel>{t('profile.support')}</SectionLabel>
      <ListGroup>
        <ListRow icon={<LifeBuoy className="size-4" />} title={t('profile.help')} to="/support" />
      </ListGroup>

      <Button
        variant="secondary"
        block
        loading={logout.isPending}
        onClick={() => logout.mutateAsync().finally(() => navigate('/'))}
      >
        <LogOut className="size-4" aria-hidden />
        {t('auth.signOut')}
      </Button>
      <p className="text-center text-xs text-ink-500">{t('app.notASeller')}</p>
    </div>
  );
}
