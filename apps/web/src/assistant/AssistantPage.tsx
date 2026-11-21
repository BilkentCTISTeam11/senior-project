import { useTranslation } from 'react-i18next';
import { RoomIllustration } from './AiPanelHero';
import { Assistant, type AssistantPanel } from './Assistant';

/**
 * Full-page Renoda AI: one copper -> sage surface under the site header. From md up the branding (title, subtitle, room
 * illustration) and the History / New chat buttons form a left column on the same surface and the chat fills the rest
 * (see `AssistantPanel.fullPage`); phones show a one-line toolbar instead.
 */
export function AssistantPage() {
  const { t } = useTranslation();
  const panel: AssistantPanel = {
    view: 'chat',
    home: () => null,
    onChat: () => undefined,
    fullPage: true,
    aside: (
      <>
        <p className="font-display text-[30px] font-bold leading-[1.05] tracking-[-0.025em] [font-optical-sizing:auto]">{t('assistant.title')}</p>
        <p className="mt-3 text-sm leading-6 text-ink-900">{t('assistant.subtitle')}</p>
        <RoomIllustration className="mt-4 w-full max-w-[15rem]" />
      </>
    ),
  };
  return (
    <section className="ai-panel-shell ai-page-shell h-[calc(100dvh-73px)] min-h-[28rem] font-sans text-ink-950 max-md:h-[calc(100dvh-57px-3.5rem-env(safe-area-inset-bottom))]">
      <h1 className="sr-only">{t('assistant.title')}</h1>
      <Assistant panel={panel} />
    </section>
  );
}
