import { LayoutTemplate, PencilRuler, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { placementSearch } from '../editor/usePlaceProduct';
import { useMe } from '../auth/auth.api';
import { composeSearch } from '../rooms/useOpenRoom';
import { cn } from '../lib/cn';
import { PageHeader } from '../components/ui/PageHeader';
import { ONBOARDING_DISMISSED_KEY, RoomsOnboarding } from '../rooms/RoomsOnboarding';
import { ScanHandoff } from '../rooms/ScanHandoff';

/** Screen 06 — Room route selection · Class B/C [FR-CAP-02/03/04 · FR-MOB-04/09]. */
export function RoomNewPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const placeId = new URLSearchParams(location.search).get('place');
  const place = placementSearch(placeId);
  // A configurator hand-off keeps its `compose` draft through the creation pages (next to a valid `place` only).
  const carry = place + composeSearch(new URLSearchParams(location.search).get('compose'), place);
  const navigate = useNavigate();
  const me = useMe();
  const aiEnabled = me.data?.entitlements?.aiEnabled === true;
  const forced = (location.state as { showOnboarding?: boolean } | null)?.showOnboarding === true;
  const dismissed = sessionStorage.getItem(ONBOARDING_DISMISSED_KEY) === 'true';
  const showOnboarding = forced || (me.data?.onboardingSeen === false && !dismissed);

  if (showOnboarding) {
    // Skipped: this page without the introduction. A reopened introduction (`forced`) is not left behind in the history.
    return <RoomsOnboarding search={carry} onComplete={(to) => navigate(to ?? `/rooms/new${carry}`, { replace: !to || forced })} />;
  }

  return (
    <section className="mx-auto max-w-[720px] md:pt-12">
      <PageHeader title={t('rooms.new.heading')} back="/rooms" />
      <p className="-mt-2 text-sm text-ink-500">{t('rooms.new.body')}</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <RouteCard
          to={`/rooms/new/configurator${carry}`}
          icon={<PencilRuler className="size-5" aria-hidden />}
          title={t('rooms.routes.configurator.title')}
          body={t('rooms.routes.configurator.body')}
        />
        <RouteCard
          to={`/rooms/new/templates${carry}`}
          icon={<LayoutTemplate className="size-5" aria-hidden />}
          title={t('rooms.routes.templates.title')}
          body={t('rooms.routes.templates.body')}
        />
        {aiEnabled && (
          <RouteCard
            className="sm:col-span-2"
            to={`/rooms/new/configurator?${carry ? `${carry.slice(1)}&` : ''}ai=1`}
            icon={<Sparkles className="size-5" aria-hidden />}
            title={t('rooms.routes.ai.title')}
            body={t('rooms.routes.ai.body')}
          />
        )}
      </div>
      <ScanHandoff placeId={place ? placeId! : undefined} />
    </section>
  );
}

function RouteCard({
  to,
  icon,
  title,
  body,
  className,
}: {
  className?: string;
  to: string;
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <Link
      to={to}
      className={cn(
        'block rounded-xl border border-ink-200 bg-ink-50 p-3 transition-colors hover:border-emerald-500 hover:bg-white',
        className,
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
        {icon}
      </span>
      <span className="mt-3 block text-[15px] font-semibold">{title}</span>
      <span className="mt-0.5 block text-sm text-ink-500">{body}</span>
    </Link>
  );
}
