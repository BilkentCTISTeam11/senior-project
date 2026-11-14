import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { BuildingBody } from '../buildings/BuildingBody';
import { useBuilding } from '../buildings/buildings.api';

export function BuildingPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const building = useBuilding(id);
  if (building.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (building.isError || !building.data) return <Alert tone="danger">{t('buildings.errors.NOT_FOUND')}</Alert>;
  return <BuildingBody id={id!} detail={building.data} />;
}
