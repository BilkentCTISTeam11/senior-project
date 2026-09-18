import { ChevronRight, LayoutTemplate, PencilRuler, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useMe } from '../auth/auth.api';
import { Card } from '../components/ui/Card';
import { PageHeader } from '../components/ui/PageHeader';
import { ONBOARDING_DISMISSED_KEY, RoomsOnboarding } from '../rooms/RoomsOnboarding';

export function RoomNewPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const me = useMe();
  const forced = (location.state as { showOnboarding?: boolean } | null)?.showOnboarding === true;
  const dismissed = sessionStorage.getItem(ONBOARDING_DISMISSED_KEY) === 'true';
  const showOnboarding = forced || (me.data?.onboardingSeen === false && !dismissed);

  if (showOnboarding) {
    return <RoomsOnboarding onComplete={() => navigate('/rooms/new', { replace: true })} />;
  }

  return (
    <section className="mx-auto max-w-2xl">
      <PageHeader title={t('rooms.new.title')} back="/rooms" />
      <h2 className="text-2xl font-semibold tracking-tight">{t('rooms.new.heading')}</h2>
      <p className="mt-2 text-sm text-ink-500">{t('rooms.new.body')}</p>
      <div className="mt-5 grid gap-3 md:grid-cols-2">
        <RouteCard
          to="/rooms/new/configurator"
          icon={<PencilRuler className="size-6" aria-hidden />}
          title={t('rooms.routes.configurator.title')}
          body={t('rooms.routes.configurator.body')}
        />
        <RouteCard
          to="/rooms/new/templates"
          icon={<LayoutTemplate className="size-6" aria-hidden />}
          title={t('rooms.routes.templates.title')}
          body={t('rooms.routes.templates.body')}
        />
      </div>
      <Card className="mt-24 border-dashed bg-ink-100/70 p-5 text-center text-sm text-ink-700 md:mt-10">
        <Smartphone className="mx-auto mb-2 size-5" aria-hidden />
        {t('rooms.captureNote')}
      </Card>
    </section>
  );
}

function RouteCard({
  to,
  icon,
  title,
  body,
}: {
  to: string;
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <Link
      to={to}
      className="flex items-center gap-3 rounded-card border border-ink-200 bg-white p-3 hover:bg-ink-50"
    >
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-ink-100 text-ink-700">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-ink-500">{body}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-ink-300" aria-hidden />
    </Link>
  );
}
