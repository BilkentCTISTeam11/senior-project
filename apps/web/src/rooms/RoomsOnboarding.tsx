import { ChevronRight, LayoutTemplate, Loader2, PencilRuler, Smartphone, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe, useSetOnboardingSeen } from '../auth/auth.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';

export const ONBOARDING_DISMISSED_KEY = 'keyif.rooms.onboardingDismissed';

/**
 * Screen 02 — Onboarding · room routes [FR-ACC-10, FR-CAP-02]: each way is a card that goes straight there, or skip.
 * `onComplete` gets the chosen way's address, or nothing when skipped, after the introduction is marked as seen.
 */
export function RoomsOnboarding({ search, onComplete }: { search: string; onComplete: (to?: string) => void }) {
  const { t } = useTranslation();
  const seen = useSetOnboardingSeen();
  const aiEnabled = useMe().data?.entitlements?.aiEnabled === true;
  const [error, setError] = useState(false);
  const [chosen, setChosen] = useState<string>();

  const complete = async (to?: string) => {
    if (seen.isPending) return;
    setError(false);
    setChosen(to);
    try {
      await seen.mutateAsync();
      sessionStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
      onComplete(to);
    } catch {
      setError(true);
    }
  };

  // The same targets as the route cards of /rooms/new.
  const routes = [
    { key: 'configurator', to: `/rooms/new/configurator${search}`, Icon: PencilRuler },
    { key: 'templates', to: `/rooms/new/templates${search}`, Icon: LayoutTemplate },
    ...(aiEnabled ? [{ key: 'ai', to: `/rooms/new/configurator?${search ? `${search.slice(1)}&` : ''}ai=1`, Icon: Sparkles }] : []),
  ];

  return (
    <section className="mx-auto max-w-[560px] md:pt-16">
      <h1 className="text-xl font-semibold tracking-tight">{t('rooms.onboarding.title')}</h1>
      <p className="mt-2 text-sm text-ink-500">{t('rooms.onboarding.body')}</p>
      <div className="mt-5 space-y-3">
        {routes.map(({ key, to, Icon }) => (
          <button
            key={key}
            type="button"
            aria-disabled={seen.isPending || undefined}
            onClick={() => void complete(to)}
            className="flex w-full items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 text-left transition-colors hover:border-ink-950 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 motion-reduce:transition-none"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
              <Icon className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{t(`rooms.routes.${key}.title`)}</span>
              <span className="block text-sm text-ink-500">{t(`rooms.routes.${key}.body`)}</span>
            </span>
            {seen.isPending && chosen === to ? (
              <Loader2 className="size-5 shrink-0 animate-spin text-ink-500" aria-hidden />
            ) : (
              <ChevronRight className="size-5 shrink-0 text-ink-500" aria-hidden />
            )}
          </button>
        ))}
      </div>
      <div className="mt-5 space-y-4">
        {error && <Alert tone="danger">{t('common.error')}</Alert>}
        <Button block variant="ghost" loading={seen.isPending && chosen === undefined} onClick={() => void complete()}>
          {t('rooms.onboarding.skip')}
        </Button>
        <p className="flex items-start gap-2 text-xs text-ink-500">
          <Smartphone className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('rooms.captureNote')}
        </p>
      </div>
    </section>
  );
}
