import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePhotoOnItsWay } from './moodboard.api';

/** The focus is nowhere: on the page, or on a pressed button that is turned off. */
const lostFocus = () => document.activeElement === document.body || document.activeElement?.matches(':disabled') === true;

/** Says that a write waits for a picture that is being sent. */
export function AfterPicture({ projectId, write }: { projectId: string; write: { isPending: boolean; isPaused: boolean } }) {
  const onItsWay = usePhotoOnItsWay(projectId);
  return onItsWay && write.isPending && write.isPaused ? <Waits /> : null;
}

function Waits() {
  const { t } = useTranslation();
  const text = useRef<HTMLParagraphElement>(null);
  /** The focus is taken when the pressed button lost it, so Escape still closes the form during the wait. What gets the focus is read out: no live region then. */
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => {
    if (lostFocus()) text.current?.focus({ preventScroll: true });
  }, []);
  return (
    <p ref={text} role={focused ? undefined : 'status'} tabIndex={-1} className="mt-2 text-sm text-ink-500 outline-none" onFocus={() => setFocused(true)}>
      {t('projects.moodboard.afterPicture')}
    </p>
  );
}

/** After a refusal the focus goes back to the button that was pressed; `other` when that is off. */
export function useFocusAfterRefusal(refused: boolean, button: RefObject<HTMLButtonElement | null>, other: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (refused && lostFocus()) (button.current?.disabled ? other.current : button.current)?.focus();
  }, [refused, button, other]);
}
