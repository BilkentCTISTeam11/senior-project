import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { useHome, useHomes } from '../rooms/homes.api';
import { UNIT_KINDS, isBuildingChanged, useAddUnit, usePatchUnit, useRemoveUnit, type BuildingLevel, type BuildingUnit, type UnitKind } from './buildings.api';
import { degToRad, radToDeg } from './footprint';
import { parseNumber } from './LevelsEditor';

const round = (n: number, digits: number) => String(Math.round(n * 10 ** digits) / 10 ** digits);

/** One unit's plain form: kind, unit no, `by`, placement (degrees in the UI, radians on the wire) and a per-home-level mapping (replace-all). */
function UnitForm({ buildingId, unit, levels, onDone, onError }: {
  buildingId: string;
  unit: BuildingUnit;
  levels: BuildingLevel[];
  onDone: () => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const patch = usePatchUnit(buildingId);
  const home = useHome(unit.homeId);
  const [kind, setKind] = useState<UnitKind>(unit.kind);
  const [unitNo, setUnitNo] = useState(unit.unitNo ?? '');
  const [by, setBy] = useState(String(unit.by));
  const [placed, setPlaced] = useState(unit.placement !== null);
  const [bx, setBx] = useState(round(unit.placement?.bx ?? 0, 3));
  const [bz, setBz] = useState(round(unit.placement?.bz ?? 0, 3));
  const [deg, setDeg] = useState(round(radToDeg(unit.placement?.bRotationY ?? 0), 2));
  const [mapping, setMapping] = useState<Record<string, string>>(() => Object.fromEntries(unit.mappings.map((m) => [m.homeLevelId, m.buildingLevelId])));
  const sortedLevels = useMemo(() => [...levels].sort((a, b) => a.sortOrder - b.sortOrder), [levels]);
  const homeLevels = useMemo(() => [...(home.data?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home.data]);

  const [placementEdited, setPlacementEdited] = useState(false); // untouched placement keeps its exact stored radians
  const nums = { by: parseNumber(by), bx: parseNumber(bx), bz: parseNumber(bz), deg: parseNumber(deg) };
  const valid = nums.by !== null && (!placed || (nums.bx !== null && nums.bz !== null && nums.deg !== null));
  const mappingsReady = home.isSuccess || home.isError; // until the home's levels are known a replace-all would wipe the mapping

  const save = () => {
    if (!valid) return;
    patch.mutate(
      {
        homeId: unit.homeId,
        body: {
          baseUpdatedAt: unit.updatedAt,
          kind,
          unitNo: unitNo.trim() === '' ? null : unitNo.trim(),
          by: nums.by!,
          ...(placementEdited ? { placement: placed ? { bx: nums.bx!, bz: nums.bz!, bRotationY: degToRad(nums.deg!) } : null } : {}),
          mappings: home.isSuccess
            ? homeLevels.filter((l) => mapping[l.id]).map((l) => ({ homeLevelId: l.id, buildingLevelId: mapping[l.id]! }))
            : unit.mappings,
        },
      },
      { onSuccess: onDone, onError },
    );
  };

  return (
    <form className="space-y-3 rounded-xl border border-ink-200 bg-white p-3" data-testid="unit-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h3 className="text-sm font-semibold">{t('buildings.units.edit', { name: unit.name })}</h3>
      <div className="grid gap-2 sm:grid-cols-3">
        <Select label={t('buildings.units.kind')} value={kind} onChange={(e) => setKind(e.target.value as UnitKind)}>
          {UNIT_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.unitKind.${k}`)}</option>)}
        </Select>
        <Field label={t('buildings.units.unitNo')} value={unitNo} maxLength={20} onChange={(e) => setUnitNo(e.target.value)} />
        <Field label={t('buildings.units.by')} hint={t('buildings.units.byHint')} inputMode="decimal" value={by} onChange={(e) => setBy(e.target.value)} error={nums.by === null ? t('buildings.invalidNumber') : undefined} />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink-700">{t('buildings.units.placement')}</legend>
        {placed ? (
          <>
            <div className="grid gap-2 sm:grid-cols-3">
              <Field label={t('buildings.units.bx')} inputMode="decimal" value={bx} onChange={(e) => { setBx(e.target.value); setPlacementEdited(true); }} error={nums.bx === null ? t('buildings.invalidNumber') : undefined} />
              <Field label={t('buildings.units.bz')} inputMode="decimal" value={bz} onChange={(e) => { setBz(e.target.value); setPlacementEdited(true); }} error={nums.bz === null ? t('buildings.invalidNumber') : undefined} />
              <Field label={t('buildings.units.rotation')} inputMode="decimal" value={deg} onChange={(e) => { setDeg(e.target.value); setPlacementEdited(true); }} error={nums.deg === null ? t('buildings.invalidNumber') : undefined} />
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => { setPlaced(false); setPlacementEdited(true); }}>{t('buildings.units.clearPlacement')}</Button>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink-500">{t('buildings.units.unplaced')}</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => { setPlaced(true); setPlacementEdited(true); }}>{t('buildings.units.place')}</Button>
          </div>
        )}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink-700">{t('buildings.units.mapping')}</legend>
        {home.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
        {home.isError && <Alert tone="warning">{t('buildings.units.mappingUnavailable')}</Alert>}
        <div className="grid gap-2 sm:grid-cols-2">
          {homeLevels.map((l) => (
            <Select key={l.id} label={t('buildings.units.homeLevel', { name: l.name })} value={mapping[l.id] ?? ''}
              onChange={(e) => setMapping((m) => ({ ...m, [l.id]: e.target.value }))}>
              <option value="">{t('buildings.units.noLevel')}</option>
              {sortedLevels.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!valid || !mappingsReady} loading={patch.isPending}>{t('common.save')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

const levelSummary = (unit: BuildingUnit, levels: BuildingLevel[]): string => {
  const ids = new Set(unit.mappings.map((m) => m.buildingLevelId));
  return levels.filter((l) => ids.has(l.id)).sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.name).join(', ');
};

export function UnitsPanel({ buildingId, levels, units }: { buildingId: string; levels: BuildingLevel[]; units: BuildingUnit[] }) {
  const { t } = useTranslation();
  const homes = useHomes();
  const add = useAddUnit(buildingId);
  const remove = useRemoveUnit(buildingId);
  const [editing, setEditing] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();

  const inBuilding = new Set(units.map((u) => u.homeId));
  const candidates = (homes.data ?? []).filter((h) => !inBuilding.has(h.id));
  const fail = (e: unknown) => {
    if (isBuildingChanged(e)) {
      setEditing(null); // the mutation already refetched: the form reopens on the fresh row
      setNotice(t('buildings.changed'));
      setError(undefined);
    } else {
      setNotice(undefined);
      setError(e);
    }
  };

  return (
    <Card className="space-y-3 p-4" aria-labelledby="units-title">
      <SectionLabel id="units-title">{t('buildings.units.title')}</SectionLabel>
      {error != null && <Alert tone="danger">{toErrorText(t, error, 'buildings')}</Alert>}
      {notice && <Alert tone="warning">{notice}</Alert>}
      {units.length === 0 ? (
        <p className="text-sm text-ink-500">{t('buildings.units.empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ink-500">
              <tr>
                <th scope="col" className="py-1 pr-3">{t('buildings.units.unitNo')}</th>
                <th scope="col" className="py-1 pr-3">{t('buildings.units.name')}</th>
                <th scope="col" className="py-1 pr-3">{t('buildings.units.kind')}</th>
                <th scope="col" className="py-1 pr-3">{t('buildings.units.levels')}</th>
                <th scope="col" className="py-1 pr-3">{t('buildings.units.state')}</th>
                <th scope="col" className="py-1"><span className="sr-only">{t('buildings.units.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.homeId} className="border-t border-ink-200 align-top" data-testid={`unit-${u.homeId}`}>
                  <td className="py-2 pr-3">{u.unitNo ?? '—'}</td>
                  <td className="py-2 pr-3">{u.removed ? <span className="text-ink-500">{t('buildings.units.removedName')}</span> : <Link className="underline" to={`/homes/${u.homeId}`}>{u.name}</Link>}</td>
                  <td className="py-2 pr-3">{t(`buildings.unitKind.${u.kind}`)}</td>
                  <td className="py-2 pr-3">{levelSummary(u, levels) || '—'}</td>
                  <td className="py-2 pr-3">
                    {u.removed ? t('buildings.units.removed') : u.placement ? t('buildings.units.placed') : t('buildings.units.notPlaced')}
                  </td>
                  <td className="space-x-1 whitespace-nowrap py-2">
                    {!u.removed && <Button size="sm" variant="secondary" onClick={() => { setNotice(undefined); setEditing(u.homeId); }} aria-label={t('buildings.units.editNamed', { name: u.name })}>{t('buildings.units.editShort')}</Button>}
                    <Button size="sm" variant="ghost" onClick={() => { setError(undefined); remove.mutate(u.homeId, { onError: fail }); }} aria-label={t('buildings.units.removeNamed', { name: u.name || u.homeId })}>{t('buildings.units.remove')}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {units.filter((u) => u.homeId === editing).map((u) => (
        <UnitForm key={`${u.homeId}:${u.updatedAt}`} buildingId={buildingId} unit={u} levels={levels} onDone={() => setEditing(null)} onError={fail} />
      ))}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pick) return;
          setError(undefined);
          setNotice(undefined);
          add.mutate({ homeId: pick }, { onSuccess: () => setPick(''), onError: fail });
        }}
      >
        <Select label={t('buildings.units.pickHome')} value={pick} onChange={(e) => setPick(e.target.value)} className="min-w-56 flex-1">
          <option value="">{candidates.length === 0 ? t('buildings.units.noHomes') : t('buildings.units.pickPlaceholder')}</option>
          {candidates.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </Select>
        <Button type="submit" disabled={!pick} loading={add.isPending}>
          <Plus className="size-4" aria-hidden />
          {t('buildings.units.addHome')}
        </Button>
      </form>
    </Card>
  );
}
