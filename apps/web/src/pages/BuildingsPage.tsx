import { Building2, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { BUILDING_KINDS, useBuildings, useCreateBuilding, type BuildingKind } from '../buildings/buildings.api';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';

export function BuildingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const buildings = useBuildings();
  const create = useCreateBuilding();
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [blockName, setBlockName] = useState('');
  const [kind, setKind] = useState<BuildingKind>('RESIDENTIAL');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate(
      { name: name.trim(), kind, ...(blockName.trim() ? { blockName: blockName.trim() } : {}) },
      { onSuccess: (detail) => void navigate(`/buildings/${detail.building.id}`) },
    );
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('buildings.title')}
        back="/rooms"
        actions={
          <Button size="sm" onClick={() => setFormOpen((o) => !o)} aria-expanded={formOpen}>
            <Plus className="size-4" aria-hidden />
            {t('buildings.new')}
          </Button>
        }
      />
      {formOpen && (
        <Card className="p-4">
          <form className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_12rem_auto]" onSubmit={submit} data-testid="building-form">
            <Field label={t('buildings.fields.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
            <Field label={t('buildings.fields.blockName')} value={blockName} maxLength={40} onChange={(e) => setBlockName(e.target.value)} />
            <Select label={t('buildings.fields.kind')} value={kind} onChange={(e) => setKind(e.target.value as BuildingKind)}>
              {BUILDING_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.kind.${k}`)}</option>)}
            </Select>
            <Button type="submit" disabled={!name.trim()} loading={create.isPending}>{t('buildings.create')}</Button>
          </form>
          {create.isError && (
            <Alert tone="danger" className="mt-3">
              {toErrorText(t, create.error, 'buildings')}{' '}
              {isApiError(create.error) && create.error.code === 'QUOTA_EXCEEDED' && <Link to="/plans" className="underline">{t('buildings.seePlans')}</Link>}
            </Alert>
          )}
        </Card>
      )}
      {buildings.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {buildings.isError && <Alert tone="danger">{t('common.error')}</Alert>}
      {buildings.data?.length === 0 && (
        <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-ink-50 p-10 text-center">
          <Building2 className="size-10 text-ink-300" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold">{t('buildings.empty')}</h2>
          <p className="mt-1 text-sm text-ink-500">{t('buildings.emptyBody')}</p>
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {buildings.data?.map((b) => (
          <li key={b.id}>
            <Link to={`/buildings/${b.id}`} className="block rounded-xl border border-ink-200 bg-white p-4 hover:bg-ink-50" data-testid={`building-card-${b.id}`}>
              <h2 className="truncate text-base font-semibold">{b.name}</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                {[b.blockName, t(`buildings.kind.${b.kind}`)].filter(Boolean).join(' · ')}
              </p>
              <p className="mt-2 text-xs text-ink-500">
                {t('buildings.counts', { levels: t('buildings.levelCount', { count: b.levelCount }), units: t('buildings.unitCount', { count: b.unitCount }) })}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
