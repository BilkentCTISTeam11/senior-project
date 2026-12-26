import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card, SectionLabel } from '../../components/ui/Card';
import { useMoodboard } from './moodboard.api';

const SCOPE = 'projects.moodboard';

/** PRO-V1-24: the way from the project to its moodboard. Mounted only while the feature is on, so without it nothing is asked for. */
export function MoodboardCard({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const board = useMoodboard(projectId);
  const count = board.data?.items.length;
  return (
    <Card className="p-4" data-testid="project-moodboard">
      <SectionLabel>{t(`${SCOPE}.title`)}</SectionLabel>
      <p className="mt-1 text-sm text-ink-500">{t(`${SCOPE}.hint`)}</p>
      {board.isPending && <p className="mt-3 text-sm text-ink-500">{t('common.loading')}</p>}
      {board.isError ? (
        <Alert tone="danger" className="mt-3">
          {t(`${SCOPE}.loadFailed`)}
          <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={() => void board.refetch()}>{t('projects.retry')}</Button>
        </Alert>
      ) : (
        count !== undefined && <p className="mt-3 text-sm">{count === 0 ? t(`${SCOPE}.none`) : t(`${SCOPE}.cards`, { count })}</p>
      )}
      <Link to={`/projects/${projectId}/moodboard`} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-emerald-700 hover:underline">
        {t(`${SCOPE}.open`)}
      </Link>
    </Card>
  );
}
