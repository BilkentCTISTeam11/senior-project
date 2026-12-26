import { useTranslation } from 'react-i18next';
import { usePhotoOnItsWay } from './moodboard.api';

/** Says that a write waits for a picture that is being sent. */
export function AfterPicture({ projectId, write }: { projectId: string; write: { isPending: boolean; isPaused: boolean } }) {
  const { t } = useTranslation();
  const onItsWay = usePhotoOnItsWay(projectId);
  if (!onItsWay || !write.isPending || !write.isPaused) return null;
  return <p role="status" className="mt-2 text-sm text-ink-500">{t('projects.moodboard.afterPicture')}</p>;
}
