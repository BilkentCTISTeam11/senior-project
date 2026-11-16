import { Plus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { useHome, useHomes } from '../rooms/homes.api';
import {
  BB_NO_MAX_LENGTH, MAX_DEED_AREA, UNIT_KINDS, UNIT_NO_MAX_LENGTH, isBuildingChanged, useAddUnit, usePatchUnit, useRemoveUnit,
  type BuildingDetailUnit, type BuildingLevel, type UnitKind,
} from './buildings.api';
import { splitValidation } from './fieldErrors';
import { degToRad, radToDeg } from './footprint';
import { parseNumber } from './parseNumber';
import { defaultUnitRotation } from './unitPlacement';
import { summaryText, UnitWarnings } from './UnitWarnings';

const round = (n: number, digits: number) => String(Math.round(n * 10 ** digits) / 10 ** digits);

/** API property path -> form field, for the per-field message of a 400. */
const UNIT_FIELDS = { unitNo: 'unitNo', bbNo: 'bbNo', deedGrossArea: 'deedGrossArea', by: 'by', 'placement.bx': 'bx', 'placement.bz': 'bz', 'placement.bRotationY': 'rotation' };

/**
 * One unit's plain form: kind, unit no, BB no, title-deed gross area (the user's own declaration, display only), `by`, placement
 * (degrees in the UI, radians on the wire; a NEW placement starts at `-homeViewAngle(home)`) and a per-home-level mapping (replace-all).
 */
function UnitForm({ buildingId, unit, levels, allUnits, onDone, onSaved, onError }: {
  buildingId: string;
  unit: BuildingDetailUnit;
  levels: BuildingLevel[];
  /** Every unit of the building: the warnings name the other unit of an overlap. */
  allUnits: BuildingDetailUnit[];
  /** Cancel. */
  onDone: () => void;
  /** The save went through. */
  onSaved: () => void;
  /** An error that names no field of this form. */
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const patch = usePatchUnit(buildingId);
  const home = useHome(unit.homeId);
  const [kind, setKind] = useState<UnitKind>(unit.kind);
  const [unitNo, setUnitNo] = useState(unit.unitNo ?? '');
  const [bbNo, setBbNo] = useState(unit.bbNo ?? '');
  const initialDeed = unit.deedGrossArea === null ? '' : String(unit.deedGrossArea);
  const [deed, setDeed] = useState(initialDeed);
  const [serverFields, setServerFields] = useState<Record<string, string>>({}); // the API's 400 messages per field
  const [by, setBy] = useState(String(unit.by));
  const [placed, setPlaced] = useState(unit.placement !== null);
  const [bx, setBx] = useState(round(unit.placement?.bx ?? 0, 3));
  const [bz, setBz] = useState(round(unit.placement?.bz ?? 0, 3));
  const [deg, setDeg] = useState(round(radToDeg(unit.placement?.bRotationY ?? 0), 2));
  // The exact radians behind the degrees text (a typed value is rounded to 0.01 degree; an untouched one keeps its exact angle).
  const [exactRotation, setExactRotation] = useState({ radians: unit.placement?.bRotationY ?? 0, text: round(radToDeg(unit.placement?.bRotationY ?? 0), 2) });
  const [autoRotation, setAutoRotation] = useState(false);
  const [mapping, setMapping] = useState<Record<string, string>>(() => Object.fromEntries(unit.mappings.map((m) => [m.homeLevelId, m.buildingLevelId])));
  const sortedLevels = useMemo(() => [...levels].sort((a, b) => a.sortOrder - b.sortOrder), [levels]);
  const homeLevels = useMemo(() => [...(home.data?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home.data]);

  const [placementEdited, setPlacementEdited] = useState(false); // untouched placement keeps its exact stored radians
  const nums = { by: parseNumber(by), bx: parseNumber(bx), bz: parseNumber(bz), deg: parseNumber(deg) };
  // The deed area is the user's own figure: above 0 and at most MAX_DEED_AREA (the API accepts 0 too). A stored value that fails this
  // (0) is not the user's edit, so it neither blocks the save nor changes.
  const deedEdited = deed !== initialDeed;
  const deedValue = deed.trim() === '' ? null : parseNumber(deed);
  const deedInvalid = deedEdited && deed.trim() !== '' && (deedValue === null || deedValue <= 0 || deedValue > MAX_DEED_AREA);
  const valid = nums.by !== null && !deedInvalid && (!placed || (nums.bx !== null && nums.bz !== null && nums.deg !== null));
  const mappingsReady = home.isSuccess || home.isError; // until the home's levels are known a replace-all would wipe the mapping (and the start rotation would be a guess)

  const clearServer = (field: string) => setServerFields(({ [field]: _gone, ...rest }) => rest);
  const startPlacement = () => {
    const radians = defaultUnitRotation(home.data); // rotation 0 when the home could not be read
    const text = round(radToDeg(radians), 2);
    setPlaced(true);
    setPlacementEdited(true);
    setDeg(text);
    setExactRotation({ radians, text });
    setAutoRotation(radians !== 0);
  };

  const save = () => {
    if (!valid) return;
    setServerFields({});
    patch.mutate(
      {
        homeId: unit.homeId,
        body: {
          baseUpdatedAt: unit.updatedAt,
          kind,
          unitNo: unitNo.trim() === '' ? null : unitNo.trim(),
          bbNo: bbNo.trim() === '' ? null : bbNo.trim(),
          deedGrossArea: deedEdited ? deedValue : unit.deedGrossArea,
          by: nums.by!,
          ...(placementEdited ? { placement: placed ? { bx: nums.bx!, bz: nums.bz!, bRotationY: deg === exactRotation.text ? exactRotation.radians : degToRad(nums.deg!) } : null } : {}),
          mappings: home.isSuccess
            ? homeLevels.filter((l) => mapping[l.id]).map((l) => ({ homeLevelId: l.id, buildingLevelId: mapping[l.id]! }))
            : unit.mappings,
        },
      },
      {
        onSuccess: onSaved,
        onError: (e) => {
          const split = splitValidation(e, UNIT_FIELDS);
          if (split) setServerFields(split.fields);
          if (!split || split.rest.length > 0) onError(e); // a message naming no field of this form is the panel's to show
        },
      },
    );
  };

  return (
    <form className="space-y-3 rounded-xl border border-ink-200 bg-white p-3" data-testid="unit-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h3 className="text-sm font-semibold">{t('buildings.units.edit', { name: unit.name })}</h3>
      {unit.roomSummary && <p className="text-sm text-ink-700" data-testid="unit-summary">{summaryText(t, unit.roomSummary)}</p>}
      <UnitWarnings warnings={unit.warnings} levels={levels} units={allUnits} />
      <div className="grid gap-2 sm:grid-cols-3">
        <Select label={t('buildings.units.kind')} value={kind} onChange={(e) => setKind(e.target.value as UnitKind)}>
          {UNIT_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.unitKind.${k}`)}</option>)}
        </Select>
        <Field label={t('buildings.units.unitNo')} value={unitNo} maxLength={UNIT_NO_MAX_LENGTH} error={serverFields.unitNo}
          onChange={(e) => { setUnitNo(e.target.value); clearServer('unitNo'); }} />
        <Field label={t('buildings.units.by')} hint={t('buildings.units.byHint')} inputMode="decimal" value={by} onChange={(e) => { setBy(e.target.value); clearServer('by'); }}
          error={nums.by === null ? t('buildings.invalidNumber') : serverFields.by} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t('buildings.units.bbNo')} value={bbNo} maxLength={BB_NO_MAX_LENGTH} error={serverFields.bbNo}
          onChange={(e) => { setBbNo(e.target.value); clearServer('bbNo'); }} />
        <Field label={t('buildings.units.deedGrossArea')} hint={t('buildings.units.deedHint')} inputMode="decimal" value={deed}
          onChange={(e) => { setDeed(e.target.value); clearServer('deedGrossArea'); }}
          error={deedInvalid ? t('buildings.units.invalidDeed') : serverFields.deedGrossArea} />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink-700">{t('buildings.units.placement')}</legend>
        {placed ? (
          <>
            <div className="grid gap-2 sm:grid-cols-3">
              <Field label={t('buildings.units.bx')} inputMode="decimal" value={bx} onChange={(e) => { setBx(e.target.value); setPlacementEdited(true); clearServer('bx'); }} error={nums.bx === null ? t('buildings.invalidNumber') : serverFields.bx} />
              <Field label={t('buildings.units.bz')} inputMode="decimal" value={bz} onChange={(e) => { setBz(e.target.value); setPlacementEdited(true); clearServer('bz'); }} error={nums.bz === null ? t('buildings.invalidNumber') : serverFields.bz} />
              <Field label={t('buildings.units.rotation')} inputMode="decimal" value={deg} hint={autoRotation && deg === exactRotation.text ? t('buildings.units.rotationAuto') : undefined}
                onChange={(e) => { setDeg(e.target.value); setPlacementEdited(true); clearServer('rotation'); }} error={nums.deg === null ? t('buildings.invalidNumber') : serverFields.rotation} />
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => { setPlaced(false); setPlacementEdited(true); }}>{t('buildings.units.clearPlacement')}</Button>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink-500">{t('buildings.units.unplaced')}</span>
            <Button type="button" size="sm" variant="secondary" disabled={!mappingsReady} onClick={startPlacement}>{t('buildings.units.place')}</Button>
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

const levelSummary = (unit: BuildingDetailUnit, levels: BuildingLevel[]): string => {
  const ids = new Set(unit.mappings.map((m) => m.buildingLevelId));
  return levels.filter((l) => ids.has(l.id)).sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.name).join(', ');
};

export function UnitsPanel({ buildingId, levels, units }: { buildingId: string; levels: BuildingLevel[]; units: BuildingDetailUnit[] }) {
  const { t } = useTranslation();
  const homes = useHomes();
  const add = useAddUnit(buildingId);
  const remove = useRemoveUnit(buildingId);
  const removing = useRef(false); // set synchronously: a second click can arrive before the pending state has rendered
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();

  const inBuilding = new Set(units.map((u) => u.homeId));
  const candidates = (homes.data ?? []).filter((h) => !inBuilding.has(h.id));
  const ok = () => { setError(undefined); setNotice(undefined); }; // a later success makes an earlier error stale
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

  const confirmRemoval = (homeId: string) => {
    if (removing.current) return;
    removing.current = true;
    setError(undefined);
    remove.mutate(homeId, {
      onSuccess: () => { setConfirmRemove(null); ok(); },
      onError: (e) => { setConfirmRemove(null); fail(e); },
      onSettled: () => { removing.current = false; },
    });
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
                <th scope="col" className="py-1 pr-3">{t('buildings.warnings.column')}</th>
                <th scope="col" className="py-1"><span className="sr-only">{t('buildings.units.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.homeId} className="border-t border-ink-200 align-top" data-testid={`unit-${u.homeId}`}>
                  <td className="py-2 pr-3">{u.unitNo ?? '—'}</td>
                  <td className="py-2 pr-3">{u.removed ? <span className="text-ink-500">{t('buildings.units.removedName')}</span> : <Link className="underline" to={`/homes/${u.homeId}`}>{u.name}</Link>}</td>
                  <td className="py-2 pr-3">
                    {t(`buildings.unitKind.${u.kind}`)}
                    {u.roomSummary && <span className="block text-xs text-ink-500" data-testid={`unit-summary-${u.homeId}`}>{summaryText(t, u.roomSummary)}</span>}
                  </td>
                  <td className="py-2 pr-3">{levelSummary(u, levels) || '—'}</td>
                  <td className="py-2 pr-3">
                    {u.removed ? t('buildings.units.removed') : u.placement ? t('buildings.units.placed') : t('buildings.units.notPlaced')}
                  </td>
                  <td className="py-2 pr-3">{!u.removed && <UnitWarnings warnings={u.warnings} levels={levels} units={units} />}</td>
                  <td className="space-x-1 whitespace-nowrap py-2">
                    {confirmRemove === u.homeId ? (
                      <div className="max-w-64 space-y-2 whitespace-normal text-sm text-danger-600" data-testid={`unit-confirm-${u.homeId}`}>
                        <p>{t('buildings.units.removeConfirm', { name: u.name || u.homeId })}</p>
                        <div className="flex gap-2">
                          <Button size="sm" variant="danger" loading={remove.isPending && remove.variables === u.homeId}
                            aria-label={t('buildings.units.removeYesNamed', { name: u.name || u.homeId })} onClick={() => confirmRemoval(u.homeId)}>
                            {t('buildings.units.removeYes')}
                          </Button>
                          <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => setConfirmRemove(null)}>{t('common.cancel')}</Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {!u.removed && <Button size="sm" variant="secondary" onClick={() => { setNotice(undefined); setEditing(u.homeId); }} aria-label={t('buildings.units.editNamed', { name: u.name })}>{t('buildings.units.editShort')}</Button>}
                        <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => setConfirmRemove(u.homeId)} aria-label={t('buildings.units.removeNamed', { name: u.name || u.homeId })}>{t('buildings.units.remove')}</Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {units.filter((u) => u.homeId === editing).map((u) => (
        <UnitForm key={`${u.homeId}:${u.updatedAt}`} buildingId={buildingId} unit={u} levels={levels} allUnits={units} onDone={() => setEditing(null)} onSaved={() => { setEditing(null); ok(); }} onError={fail} />
      ))}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pick) return;
          setError(undefined);
          setNotice(undefined);
          add.mutate({ homeId: pick }, { onSuccess: () => { setPick(''); ok(); }, onError: fail });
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
