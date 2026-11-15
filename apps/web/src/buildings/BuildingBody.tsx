import { Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { toErrorText } from '../lib/errorText';
import { BuildingPlan } from './BuildingPlan';
import { splitValidation } from './fieldErrors';
import { NorthPreview } from './NorthArrow';
import { northToDegrees, parseNorthDegrees } from './northAngle';
import { BUILDING_KINDS, isBuildingChanged, useDeleteBuilding, usePatchBuilding, type BuildingDetail, type BuildingKind } from './buildings.api';
import { LevelsEditor } from './LevelsEditor';
import { SchedulePanel } from './SchedulePanel';
import { UnitsPanel } from './UnitsPanel';

/** API property path -> form field, for the per-field message of a 400. */
const HEADER_FIELDS = { name: 'name', blockName: 'blockName', kind: 'kind', northAngle: 'northAngle' };

function Header({ id, detail }: { id: string; detail: BuildingDetail }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { building } = detail;
  const patch = usePatchBuilding(id);
  const remove = useDeleteBuilding(id);
  const deleting = useRef(false); // set synchronously: a second click can arrive before the pending state has rendered
  const northHelpId = useId();
  const [name, setName] = useState(building.name);
  const [blockName, setBlockName] = useState(building.blockName ?? '');
  const [kind, setKind] = useState<BuildingKind>(building.kind);
  const [north, setNorth] = useState(northToDegrees(building.northAngle)); // degrees in the UI, radians on the wire (see northAngle.ts)
  const [serverFields, setServerFields] = useState<Record<string, string>>({}); // the API's 400 messages per field
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [syncedAt, setSyncedAt] = useState(building.updatedAt);
  if (syncedAt !== building.updatedAt) { // a refetch brought a newer row: the form follows it, the notice stays
    setSyncedAt(building.updatedAt);
    setName(building.name);
    setBlockName(building.blockName ?? '');
    setKind(building.kind);
    setNorth(northToDegrees(building.northAngle));
    setServerFields({});
  }
  const northInput = parseNorthDegrees(north);
  const northDirty = north !== northToDegrees(building.northAngle); // untouched: the stored radians are not sent back rounded
  const dirty = name.trim() !== building.name || blockName.trim() !== (building.blockName ?? '') || kind !== building.kind || northDirty;
  const clearServer = (field: string) => setServerFields(({ [field]: _gone, ...rest }) => rest);

  const save = () => {
    setError(undefined);
    setNotice(undefined);
    setServerFields({});
    patch.mutate(
      {
        baseUpdatedAt: building.updatedAt,
        name: name.trim(),
        blockName: blockName.trim() === '' ? null : blockName.trim(),
        kind,
        ...(northDirty ? { northAngle: northInput.kind === 'ok' ? northInput.radians : null } : {}), // empty clears it
      },
      {
        onError: (e) => {
          if (isBuildingChanged(e)) {
            setNotice(t('buildings.changed')); // the mutation refetches; the form then follows the fresh row
            return;
          }
          const split = splitValidation(e, HEADER_FIELDS);
          if (split) setServerFields(split.fields);
          if (!split || split.rest.length > 0) setError(e);
        },
      },
    );
  };

  return (
    <>
      <PageHeader title={building.name} subtitle={building.blockName ?? undefined} back="/buildings" />
      <Card className="space-y-3 p-4">
        <form className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_12rem_auto]" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }} data-testid="building-header-form">
          <Field label={t('buildings.fields.name')} value={name} maxLength={80} error={serverFields.name} onChange={(e) => { setName(e.target.value); clearServer('name'); }} />
          <Field label={t('buildings.fields.blockName')} value={blockName} maxLength={40} error={serverFields.blockName} onChange={(e) => { setBlockName(e.target.value); clearServer('blockName'); }} />
          <Select label={t('buildings.fields.kind')} value={kind} onChange={(e) => { setKind(e.target.value as BuildingKind); clearServer('kind'); }}>
            {BUILDING_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.kind.${k}`)}</option>)}
          </Select>
          <Button type="submit" disabled={!dirty || !name.trim() || northInput.kind === 'invalid'} loading={patch.isPending}>{t('common.save')}</Button>
          <div className="flex flex-wrap items-end gap-3 sm:col-span-full">
            <Field className="w-40" label={t('buildings.north.label')} inputMode="decimal" value={north}
              aria-describedby={northInput.kind === 'invalid' || serverFields.northAngle ? undefined : northHelpId} // an error replaces it (Field's own id)
              error={northInput.kind === 'invalid' ? t('buildings.north.invalid') : serverFields.northAngle}
              onChange={(e) => { setNorth(e.target.value); clearServer('northAngle'); }} />
            <Button type="button" size="sm" variant="secondary" disabled={north === ''} onClick={() => { setNorth(''); clearServer('northAngle'); }}>{t('buildings.north.clear')}</Button>
            <NorthPreview radians={northInput.kind === 'ok' ? northInput.radians : null} />
            <p id={northHelpId} className="min-w-48 flex-1 text-sm text-ink-500">{t('buildings.north.hint')}</p>
          </div>
        </form>
        {notice && <Alert tone="warning">{notice}</Alert>}
        {error != null && <Alert tone="danger">{toErrorText(t, error, 'buildings')}</Alert>}
        {confirming ? (
          <Alert tone="danger">
            <p>{t('buildings.deleteConfirm', { name: building.name })}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="danger" loading={remove.isPending}
                onClick={() => {
                  if (deleting.current) return;
                  deleting.current = true;
                  remove.mutate(undefined, {
                    onSuccess: () => void navigate('/buildings', { replace: true }), // replace: back does not return to the deleted building
                    onError: setError,
                    onSettled: () => { deleting.current = false; },
                  });
                }}>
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

/**
 * The building's views as tabs (Rev 3 R3-5a): Plan works today; the 3D view (R3-6) and the layout mode (R3-7) are separate slices that
 * fill their own panel and enable their own tab, so neither has to edit the rest of this file.
 */
function ViewTabs({ id, detail }: { id: string; detail: BuildingDetail }) {
  const { t } = useTranslation();
  const tab = 'rounded-t-lg border-b-2 px-4 py-2 text-sm';
  return (
    <div className="space-y-3">
      <div role="tablist" aria-label={t('buildings.tabs.label')} className="flex gap-1 border-b border-ink-200">
        <button type="button" role="tab" id="building-tab-plan" aria-selected aria-controls="building-panel-plan" className={`${tab} border-emerald-600 font-semibold text-ink-950`}>
          {t('buildings.tabs.plan')}
        </button>
        <button type="button" role="tab" id="building-tab-3d" aria-selected={false} disabled className={`${tab} border-transparent text-ink-300 disabled:cursor-not-allowed`}>
          {t('buildings.tabs.view3d')}
        </button>
        <button type="button" role="tab" id="building-tab-layout" aria-selected={false} disabled className={`${tab} border-transparent text-ink-300 disabled:cursor-not-allowed`}>
          {t('buildings.tabs.layout')}
        </button>
      </div>
      <div role="tabpanel" id="building-panel-plan" aria-labelledby="building-tab-plan">
        <BuildingPlan buildingId={id} levels={detail.levels} units={detail.units} northAngle={detail.building.northAngle} />
      </div>
    </div>
  );
}

export function BuildingBody({ id, detail }: { id: string; detail: BuildingDetail }) {
  return (
    <div className="space-y-4">
      <Header key={detail.building.id} id={id} detail={detail} />
      <LevelsEditor buildingId={id} levels={detail.levels} />
      <UnitsPanel buildingId={id} levels={detail.levels} units={detail.units} />
      <SchedulePanel buildingId={id} schedule={detail.schedule} />
      <ViewTabs id={id} detail={detail} />
    </div>
  );
}
