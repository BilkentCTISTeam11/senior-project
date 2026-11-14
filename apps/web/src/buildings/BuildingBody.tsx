import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { toErrorText } from '../lib/errorText';
import { BuildingPlan } from './BuildingPlan';
import { BUILDING_KINDS, isBuildingChanged, useDeleteBuilding, usePatchBuilding, type BuildingDetail, type BuildingKind } from './buildings.api';
import { LevelsEditor } from './LevelsEditor';
import { SchedulePanel } from './SchedulePanel';
import { UnitsPanel } from './UnitsPanel';

function Header({ id, detail }: { id: string; detail: BuildingDetail }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { building } = detail;
  const patch = usePatchBuilding(id);
  const remove = useDeleteBuilding(id);
  const [name, setName] = useState(building.name);
  const [blockName, setBlockName] = useState(building.blockName ?? '');
  const [kind, setKind] = useState<BuildingKind>(building.kind);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [syncedAt, setSyncedAt] = useState(building.updatedAt);
  if (syncedAt !== building.updatedAt) { // a refetch brought a newer row: the form follows it, the notice stays
    setSyncedAt(building.updatedAt);
    setName(building.name);
    setBlockName(building.blockName ?? '');
    setKind(building.kind);
  }
  const dirty = name.trim() !== building.name || blockName.trim() !== (building.blockName ?? '') || kind !== building.kind;

  const save = () => {
    setError(undefined);
    setNotice(undefined);
    patch.mutate(
      { baseUpdatedAt: building.updatedAt, name: name.trim(), blockName: blockName.trim() === '' ? null : blockName.trim(), kind },
      {
        onError: (e) => {
          if (isBuildingChanged(e)) {
            setNotice(t('buildings.changed')); // the mutation refetches; the form then follows the fresh row
          } else setError(e);
        },
      },
    );
  };

  return (
    <>
      <PageHeader title={building.name} subtitle={building.blockName ?? undefined} back="/buildings" />
      <Card className="space-y-3 p-4">
        <form className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_12rem_auto]" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }} data-testid="building-header-form">
          <Field label={t('buildings.fields.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <Field label={t('buildings.fields.blockName')} value={blockName} maxLength={40} onChange={(e) => setBlockName(e.target.value)} />
          <Select label={t('buildings.fields.kind')} value={kind} onChange={(e) => setKind(e.target.value as BuildingKind)}>
            {BUILDING_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.kind.${k}`)}</option>)}
          </Select>
          <Button type="submit" disabled={!dirty || !name.trim()} loading={patch.isPending}>{t('common.save')}</Button>
        </form>
        {notice && <Alert tone="warning">{notice}</Alert>}
        {error != null && <Alert tone="danger">{toErrorText(t, error, 'buildings')}</Alert>}
        {confirming ? (
          <Alert tone="danger">
            <p>{t('buildings.deleteConfirm', { name: building.name })}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="danger" loading={remove.isPending}
                onClick={() => remove.mutate(undefined, { onSuccess: () => void navigate('/buildings', { replace: true }), onError: setError })}>
                {t('buildings.deleteYes')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
            </div>
          </Alert>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
            {t('buildings.delete')}
          </Button>
        )}
        <p className="text-xs text-ink-500">{t('buildings.deleteNote')}</p>
      </Card>
    </>
  );
}

export function BuildingBody({ id, detail }: { id: string; detail: BuildingDetail }) {
  return (
    <div className="space-y-4">
      <Header key={detail.building.id} id={id} detail={detail} />
      <LevelsEditor buildingId={id} levels={detail.levels} />
      <UnitsPanel buildingId={id} levels={detail.levels} units={detail.units} />
      <SchedulePanel buildingId={id} schedule={detail.schedule} />
      <BuildingPlan buildingId={id} levels={detail.levels} units={detail.units} />
    </div>
  );
}
