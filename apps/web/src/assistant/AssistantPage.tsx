import { useTranslation } from 'react-i18next';
import { AiPanelHero } from './AiPanelHero';
import { Assistant, type AssistantPanel } from './Assistant';

/** Same chat chrome as the browse dialog, widened to a full-page reading column. */
const pagePanel: AssistantPanel = { view: 'chat', home: () => null, onChat: () => undefined, fullPage: true };

/** Full-page Renoda AI: one copper -> sage surface that fills the area under the site header, content in a centred column. */
export function AssistantPage() {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby="assistant-heading"
      className="ai-panel-shell ai-page-shell flex h-[calc(100dvh-73px)] min-h-[28rem] flex-col overflow-hidden font-sans text-ink-950 max-md:h-[calc(100dvh-57px-3.5rem-env(safe-area-inset-bottom))]"
    >
      <AiPanelHero compact={false} titleVisible={false} heading="h1" headingId="assistant-heading" title={t('assistant.title')} home={{ title: t('assistant.title'), subtitle: t('assistant.subtitle') }} columnClassName="mx-auto w-full max-w-[48.5rem]" />
      <div className="min-h-0 flex-1">
        <Assistant panel={pagePanel} />
      </div>
    </section>
  );
}
