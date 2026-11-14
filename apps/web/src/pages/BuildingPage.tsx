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
  if (building.isError || !building.data) {
    const notFound = isApiError(building.error) && building.error.statusCode === 404;
    return (
      <Alert tone="danger">
        {notFound ? t('buildings.errors.NOT_FOUND') : t('buildings.loadFailed')}
        {!notFound && <Button size="sm" variant="secondary" className="ml-2" onClick={() => void building.refetch()}>{t('buildings.retry')}</Button>}
      </Alert>
    );
  }
  return <BuildingBody id={id!} detail={building.data} />;
}
