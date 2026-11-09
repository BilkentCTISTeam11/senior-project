import { useTranslation } from 'react-i18next';
import { Assistant } from './Assistant';
export function AssistantPage() {
  const { t } = useTranslation();
  return (
    <section className="mx-auto flex h-[calc(100dvh-11rem)] min-h-[400px] max-w-4xl flex-col overflow-hidden rounded-3xl border border-ink-200 bg-white shadow-sm md:h-[calc(100dvh-10rem)]">
      {/* The panel header carries the visible branding; the page keeps one heading for screen readers. */}
      <h1 className="sr-only">{t('assistant.title')}</h1>
      <div className="min-h-0 flex-1">
        <Assistant />
      </div>
    </section>
  );
}
