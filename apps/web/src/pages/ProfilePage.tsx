import { BadgeCheck, Bell, CreditCard, FileText, FolderKanban, LifeBuoy, LogOut, MessageSquare, RotateCcw, Settings, Shield, Sofa } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { planName } from '../lib/localNames';
import { Link, useNavigate } from 'react-router';
import { useLogout, useMe } from '../auth/auth.api';
import { usePrincipal, useRestoringSession } from '../auth/auth.store';
import { ResendVerificationNotice } from '../auth/ResendVerificationNotice';
import { RenodaLogo } from '../components/brand/RenodaLogo';
import { Button } from '../components/ui/Button';
import { ListGroup, ListRow } from '../components/ui/ListRow';
import { ONBOARDING_DISMISSED_KEY } from '../rooms/RoomsOnboarding';
import { VerifiedProfessionalBadge } from '../professional/VerifiedProfessionalBadge';

/**
 * Screen 18 — Profile [FR-ACC-04/06/09 · FR-SUB-15]. Every entry leads to a working destination or
 * is absent (NFR-USE-08). Guests see the sign-in card only.
 */
export function ProfilePage() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const restoring = useRestoringSession();
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();

  if (!principal && restoring) {
    return <p role="status" className="p-6 text-sm text-ink-500">{t('common.loading')}</p>;
  }
  if (!principal) {
    return (
      <div className="mx-auto mt-4 w-full max-w-[440px] rounded-[20px] bg-white p-5 ring-1 ring-ink-200 md:mt-16 md:p-8">
        <RenodaLogo size="lg" className="mb-5 text-ink-950" />
        <h1 className="text-xl font-semibold tracking-tight">{t('nav.profile')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('auth.signInHint')}</p>
        <div className="mt-5 space-y-3">
          <Link
            to="/login"
            state={{ returnTo: '/profile' }}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-500 text-[15px] font-semibold text-white hover:bg-emerald-600"
          >
            {t('auth.signIn')}
          </Link>
          <Link
            to="/register"
            className="flex h-12 w-full items-center justify-center rounded-xl border border-ink-200 bg-ink-50 text-[15px] font-semibold hover:bg-ink-100"
          >
            {t('auth.register')}
          </Link>
        </div>
        <Link
          to="/support"
          className="mt-4 inline-block text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('profile.help')}
        </Link>
        <Link
          to="/credits"
          className="mt-2 block text-sm text-ink-700 underline-offset-2 hover:underline"
        >
          {t('profile.credits')}
        </Link>
      </div>
    );
  }

  const data = me.data;
  const ent = data?.entitlements;

  return (
    <div className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-full bg-emerald-500 text-base font-semibold text-white">
          {(data?.name ?? principal.email).slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h1 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold tracking-tight">
            <span className="truncate">{data?.name ?? '…'}</span>
            {data?.verifiedProfessional && <VerifiedProfessionalBadge className="shrink-0" />}
          </h1>
          <p className="truncate text-xs text-ink-500">{principal.email}</p>
        </div>
      </div>

      {data && !data.emailVerified && <ResendVerificationNotice />}

      <ListGroup>
        <ListRow
          icon={<CreditCard className="size-4" />}
          title={t('profile.planShort')}
          meta={ent ? planName(t, ent.plan) : undefined}
          to="/plans"
        />
        {principal.role === 'END_USER' && (
          <ListRow
            icon={<BadgeCheck className="size-4" />}
            title={t('professional.title')}
            meta={data?.verifiedProfessional ? t('professional.verifiedShort') : undefined}
            to="/profile/professional"
          />
        )}
        {principal.role === 'END_USER' && data?.entitlements.proTools && (
          <ListRow icon={<FolderKanban className="size-4" />} title={t('projects.myProjects')} to="/projects" state={{ from: 'profile' }} />
        )}
        <ListRow
          icon={<Settings className="size-4" />}
          title={t('profile.settings')}
          to="/settings"
        />
        <ListRow
          icon={<Shield className="size-4" />}
          title={t('profile.privacyShort')}
          to="/privacy"
        />
      </ListGroup>

      <ListGroup>
        <ListRow
          icon={<Sofa className="size-4" />}
          title={t('nav.rooms')}
          meta={ent ? `${ent.rooms.used}` : undefined}
          to="/rooms"
        />
        <ListRow
          icon={<MessageSquare className="size-4" />}
          title={t('nav.messages')}
          to="/messages"
        />
        <ListRow
          icon={<Bell className="size-4" />}
          title={t('profile.notifications')}
          to="/notifications"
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

      <ListGroup>
        <ListRow icon={<LifeBuoy className="size-4" />} title={t('profile.help')} to="/support" />
        <ListRow
          icon={<FileText className="size-4" />}
          title={t('profile.credits')}
          to="/credits"
        />
      </ListGroup>

      <Button
        variant="secondary"
        block
        size="sm"
        className="h-10 rounded-lg"
        loading={logout.isPending}
        onClick={() => logout.mutateAsync().finally(() => navigate('/'))}
      >
        <LogOut className="size-4" aria-hidden />
        {t('auth.signOut')}
      </Button>
    </div>
  );
}
