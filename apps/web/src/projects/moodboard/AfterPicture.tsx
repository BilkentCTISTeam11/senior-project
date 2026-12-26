import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { usePhotoOnItsWay } from './moodboard.api';

/** Says that a write waits for a picture that is being sent. */
export function AfterPicture({ projectId, write }: { projectId: string; write: { isPending: boolean; isPaused: boolean } }) {
  const onItsWay = usePhotoOnItsWay(projectId);
  return onItsWay && write.isPending && write.isPaused ? <Waits /> : null;
}

function Waits() {
  const { t } = useTranslation();
  const text = useRef<HTMLParagraphElement>(null);
  // The pressed button is turned off and loses the focus. It stays in the form, so Escape still closes that during the wait.
  useEffect(() => {
    const at = document.activeElement;
    if (at === document.body || at?.matches(':disabled')) text.current?.focus({ preventScroll: true });
  }, []);
  return <p ref={text} role="status" tabIndex={-1} className="mt-2 text-sm text-ink-500 outline-none">{t('projects.moodboard.afterPicture')}</p>;
}
