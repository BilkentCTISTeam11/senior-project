import { LayoutTemplate, PencilRuler, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetOnboardingSeen } from '../auth/auth.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';

export const ONBOARDING_DISMISSED_KEY = 'keyif.rooms.onboardingDismissed';

/** Screen 02 — Onboarding · room routes [FR-ACC-10, FR-CAP-02]: two ways in, one "Başla". */
export function RoomsOnboarding({ onComplete }: { onComplete: () => void }) {
  const { t } = useTranslation();
  const seen = useSetOnboardingSeen();
  const [error, setError] = useState(false);

  const complete = async () => {
    setError(false);
    try {
      await seen.mutateAsync();
      sessionStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
      onComplete();
    } catch {
      setError(true);
    }
  };

  return (
    <section className="mx-auto max-w-[560px] md:pt-16">
      <h1 className="text-xl font-semibold tracking-tight">{t('rooms.onboarding.title')}</h1>
      <p className="mt-2 text-sm text-ink-500">{t('rooms.onboarding.body')}</p>
      <div className="mt-5 space-y-3">
        <OnboardingCard
          icon={<PencilRuler className="size-5" aria-hidden />}
          title={t('rooms.routes.configurator.title')}
          body={t('rooms.routes.configurator.body')}
        />
        <OnboardingCard
          icon={<LayoutTemplate className="size-5" aria-hidden />}
          title={t('rooms.routes.templates.title')}
          body={t('rooms.routes.templates.body')}
        />
      </div>
      <div className="mt-5 space-y-4">
        {error && <Alert tone="danger">{t('common.error')}</Alert>}
        <Button block loading={seen.isPending} onClick={() => void complete()}>
          {t('rooms.onboarding.start')}
        </Button>
        <p className="flex items-start gap-2 text-xs text-ink-500">
          <Smartphone className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('rooms.captureNote')}
        </p>
      </div>
    </section>
  );
}

function OnboardingCard({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
        {icon}
      </span>
      <span>
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="block text-sm text-ink-500">{body}</span>
      </span>
    </div>
  );
}
