import { useTranslation } from 'react-i18next';
import { Assistant } from './Assistant';
export function AssistantPage() {
  const { t } = useTranslation();
  return (
    <section className="mx-auto flex h-[calc(100dvh-11rem)] min-h-[400px] max-w-4xl flex-col overflow-hidden rounded-2xl border border-ink-200 md:h-[calc(100dvh-10rem)]">
      <h1 className="border-b border-ink-200 bg-white px-4 py-3 text-xl font-semibold">
        {t('assistant.title')}
      </h1>
      <div className="min-h-0 flex-1">
        <Assistant />
      </div>
    </section>
  );
}
