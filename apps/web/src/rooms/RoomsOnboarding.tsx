import { LayoutTemplate, PencilRuler, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetOnboardingSeen } from '../auth/auth.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';

export const ONBOARDING_DISMISSED_KEY = 'keyif.rooms.onboardingDismissed';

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
    <section className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-xl flex-col">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('rooms.onboarding.title')}</h1>
        <p className="mt-2 text-sm text-ink-500">{t('rooms.onboarding.body')}</p>
      </div>
      <div className="mt-5 space-y-3">
        <OnboardingCard
          icon={<PencilRuler className="size-6" aria-hidden />}
          title={t('rooms.routes.configurator.title')}
          body={t('rooms.routes.configurator.body')}
        />
        <OnboardingCard
          icon={<LayoutTemplate className="size-6" aria-hidden />}
          title={t('rooms.routes.templates.title')}
          body={t('rooms.routes.templates.body')}
        />
      </div>
      <div className="mt-auto space-y-4 pt-8">
        <p className="flex items-start gap-2 text-sm text-ink-500">
          <Smartphone className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t('rooms.captureNote')}
        </p>
        {error && <Alert tone="danger">{t('common.error')}</Alert>}
        <Button block loading={seen.isPending} onClick={() => void complete()}>
          {t('rooms.onboarding.start')}
        </Button>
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
    <Card className="flex items-center gap-3 p-3">
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-ink-100 text-ink-700">
        {icon}
      </span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-ink-500">{body}</span>
      </span>
    </Card>
  );
}
