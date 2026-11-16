import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { BuildingBody } from '../buildings/BuildingBody';
import { isApiError } from '../api/client';
import { useBuilding } from '../buildings/buildings.api';

export function BuildingPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const building = useBuilding(id);
  if (building.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  const notFound = building.isError && isApiError(building.error) && building.error.statusCode === 404;
  // A failed background refetch must not throw away an editor the user is working in: with data in the cache the editor stays and a
  // notice offers a retry. A 404 is different (the building is gone), so it replaces the editor.
  if (building.data && !notFound) {
    return (
      <>
        {building.isError && (
          <Alert tone="warning" className="mb-4">
            {t('buildings.refreshFailed')}
            <Button size="sm" variant="secondary" className="ml-2" loading={building.isFetching} onClick={() => void building.refetch()}>{t('buildings.retry')}</Button>
          </Alert>
        )}
        <BuildingBody id={id!} detail={building.data} />
      </>
    );
  }
  return (
    <Alert tone="danger">
      {notFound ? t('buildings.errors.NOT_FOUND') : t('buildings.loadFailed')}
      {!notFound && <Button size="sm" variant="secondary" className="ml-2" onClick={() => void building.refetch()}>{t('buildings.retry')}</Button>}
    </Alert>
  );
}
