import { useTranslation } from 'react-i18next';
import { RoomIllustration } from './AiPanelHero';
import { Assistant, type AssistantPanel } from './Assistant';

/** Same chat chrome as the browse dialog, widened to a full-page reading column. */
const pagePanel: AssistantPanel = { view: 'chat', home: () => null, onChat: () => undefined, fullPage: true };

/**
 * Full-page Renoda AI: one copper -> sage surface under the site header. From md up the branding (title, subtitle, room
 * illustration) lives in a slim left column so the chat gets the full height; phones show a one-line toolbar instead.
 */
export function AssistantPage() {
  const { t } = useTranslation();
  return (
    <section className="ai-panel-shell ai-page-shell flex h-[calc(100dvh-73px)] min-h-[28rem] font-sans text-ink-950 max-md:h-[calc(100dvh-57px-3.5rem-env(safe-area-inset-bottom))]">
      <h1 className="sr-only">{t('assistant.title')}</h1>
      <aside aria-hidden className="hidden w-72 shrink-0 flex-col gap-3 overflow-hidden border-r border-ink-950/[0.04] px-8 pt-12 md:flex lg:w-80">
        <p className="font-display text-[30px] font-bold leading-[1.05] tracking-[-0.025em] [font-optical-sizing:auto]">{t('assistant.title')}</p>
        <p className="text-sm leading-6 text-ink-900">{t('assistant.subtitle')}</p>
        <RoomIllustration className="mt-3 w-full max-w-[15rem]" />
      </aside>
      <div className="min-w-0 flex-1">
        <Assistant panel={pagePanel} />
      </div>
    </section>
  );
}
