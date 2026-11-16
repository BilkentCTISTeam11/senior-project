import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

function Unavailable() {
  const { t } = useTranslation();
  return <div role="alert" data-testid="home-dollhouse-error" className="grid h-64 place-items-center rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-700">{t('homes.dollhouse.unavailable')}</div>;
}

/** Non-lazy boundary for the lazy `HomeDollhouse`: a failed chunk import or render shows the unavailable note, not a crash. */
export class DollhouseBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <Unavailable /> : this.props.children;
  }
}
