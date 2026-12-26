import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { isApiError } from '../api/client';
import { RequireAuth } from '../auth/RequireAuth';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { Moodboard } from '../projects/moodboard/Moodboard';
import { useProject } from '../projects/projects.api';

/** PRO-V1-24: the moodboard of a client project. Loaded only when it is opened (`lazy` in routes/consumer.tsx). */
export function ProjectMoodboardPage() {
  return (
    <RequireAuth feature="rooms">
      <Page />
    </RequireAuth>
  );
}

function Page() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const project = useProject(id);
  if (project.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  // As on the project page: 400 is an id of the wrong form.
  const notFound = project.isError && isApiError(project.error) && (project.error.statusCode === 404 || project.error.statusCode === 400);
  if (project.data && !notFound)
    return (
      <>
        <PageHeader title={t('projects.moodboard.title')} subtitle={project.data.name} back={`/projects/${project.data.id}`} />
        <Moodboard key={project.data.id} project={project.data} />
      </>
    );
  return (
    <Alert tone="danger">
      {notFound ? t('projects.errors.NOT_FOUND') : t('projects.loadFailed')}
      {!notFound && <Button size="sm" variant="secondary" className="ml-2 h-11" onClick={() => void project.refetch()}>{t('projects.retry')}</Button>}
    </Alert>
  );
}
