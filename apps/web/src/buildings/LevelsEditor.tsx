import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import {
  LEVEL_KINDS, levelHasUnits, useAddLevel, useDeleteLevel, useOrderLevels, usePatchLevel,
  type BuildingLevel, type BuildingLevelKind,
} from './buildings.api';
import { parseNumber } from './parseNumber';

export { parseNumber };

function LevelRow({ buildingId, level, first, last, moveDisabled, onMove, onError, onOk }: {
  buildingId: string;
  level: BuildingLevel;
  first: boolean;
  last: boolean;
  /** A reorder PUT (and the refetch after it) is out: no move may start from the current order. */
  moveDisabled: boolean;
  onMove: (dir: -1 | 1) => void;
  onError: (error: unknown) => void;
  /** A write of this row succeeded: an earlier error no longer describes the page. */
  onOk: () => void;
}) {
  const { t } = useTranslation();
  const patch = usePatchLevel(buildingId);
  const remove = useDeleteLevel(buildingId);
  const removing = useRef(false); // set synchronously: a second click can arrive before the pending state has rendered
  const [name, setName] = useState(level.name);
  const [kind, setKind] = useState<BuildingLevelKind>(level.kind);
  const [elevation, setElevation] = useState(String(level.elevation));
  const [confirming, setConfirming] = useState(false);
  const elevationValue = parseNumber(elevation);
  const dirty = name.trim() !== level.name || kind !== level.kind || elevationValue !== level.elevation;
  const valid = name.trim().length > 0 && elevationValue !== null;
  const confirmDelete = () => {
    if (removing.current) return;
    removing.current = true;
    remove.mutate(level.id, {
      onSuccess: onOk,
      onError: (e) => { setConfirming(false); onError(e); },
      onSettled: () => { removing.current = false; },
    });
  };
  return (
    <li className="rounded-xl border border-ink-200 bg-white p-3" data-testid={`level-${level.id}`}>
      <div className="grid gap-2 sm:grid-cols-[1fr_10rem_7rem]">
        <Field label={t('buildings.levels.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Select label={t('buildings.levels.kind')} value={kind} onChange={(e) => setKind(e.target.value as BuildingLevelKind)}>
          {LEVEL_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.levelKind.${k}`)}</option>)}
        </Select>
        <Field label={t('buildings.levels.elevation')} inputMode="decimal" value={elevation} onChange={(e) => setElevation(e.target.value)} error={elevationValue === null ? t('buildings.invalidNumber') : undefined} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" disabled={!dirty || !valid} loading={patch.isPending}
          onClick={() => patch.mutate({ levelId: level.id, body: { name: name.trim(), kind, elevation: elevationValue! } }, { onSuccess: onOk, onError })}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="secondary" disabled={first || moveDisabled} aria-label={t('buildings.levels.moveUp', { name: level.name })} onClick={() => onMove(-1)}>
          <ArrowUp className="size-4" aria-hidden />
        </Button>
        <Button size="sm" variant="secondary" disabled={last || moveDisabled} aria-label={t('buildings.levels.moveDown', { name: level.name })} onClick={() => onMove(1)}>
          <ArrowDown className="size-4" aria-hidden />
        </Button>
        {!confirming && (
          <Button size="sm" variant="ghost" aria-label={t('buildings.levels.delete', { name: level.name })} onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      {confirming && (
        <div className="mt-2 rounded-xl border border-danger-600/30 bg-danger-600/10 px-4 py-3 text-sm text-danger-600" data-testid={`level-confirm-${level.id}`}>
          <p>{t('buildings.levels.deleteConfirm', { name: level.name })}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" loading={remove.isPending} aria-label={t('buildings.levels.deleteYesNamed', { name: level.name })} onClick={confirmDelete}>
              {t('buildings.levels.deleteYes')}
            </Button>
            <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Building levels, lowest first: add, rename, kind, elevation, reorder (whole-order PUT) and delete (409 LEVEL_HAS_UNITS names the units). */
export function LevelsEditor({ buildingId, levels }: { buildingId: string; levels: BuildingLevel[] }) {
  const { t } = useTranslation();
  const add = useAddLevel(buildingId);
  const order = useOrderLevels(buildingId);
  const [error, setError] = useState<unknown>();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BuildingLevelKind>('NORMAL');
  const [elevation, setElevation] = useState('0');
  const sorted = [...levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const elevationValue = parseNumber(elevation);

  const moving = useRef(false); // set synchronously: a second click can arrive before the pending state has rendered
  // The next order is always computed from `sorted`, i.e. the latest order the server has confirmed: the mutation stays pending until
  // its PUT answer is in the cache and the refetch after it has finished, and the buttons are disabled for that whole time.
  const move = (index: number, dir: -1 | 1) => {
    if (order.isPending || moving.current) return;
    const ids = sorted.map((l) => l.id);
    const other = index + dir;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    setError(undefined);
    moving.current = true;
    order.mutate(ids, { onError: setError, onSettled: () => { moving.current = false; } });
  };
  const blocking = levelHasUnits(error);

  return (
    <Card className="space-y-3 p-4" aria-labelledby="levels-title">
      <SectionLabel id="levels-title">{t('buildings.levels.title')}</SectionLabel>
      {error != null && (
        <Alert tone="danger">
          {blocking ? (
            <>
              {t('buildings.errors.LEVEL_HAS_UNITS')}{' '}
              <span data-testid="level-blockers">
                {blocking.map((u, i) => (
                  <span key={u.homeId}>{i > 0 && ', '}<Link className="underline" to={`/homes/${u.homeId}`}>{u.name || u.homeId}</Link></span>
                ))}
              </span>
            </>
          ) : toErrorText(t, error, 'buildings')}
        </Alert>
      )}
      {sorted.length === 0 && <p className="text-sm text-ink-500">{t('buildings.levels.empty')}</p>}
      <ul className="space-y-2">
        {sorted.map((level, i) => (
          <LevelRow key={`${level.id}:${level.name}:${level.kind}:${level.elevation}`} buildingId={buildingId} level={level}
            first={i === 0} last={i === sorted.length - 1} moveDisabled={order.isPending} onMove={(dir) => move(i, dir)} onError={setError}
            onOk={() => setError(undefined)} />
        ))}
      </ul>
      <form
        className="grid items-end gap-2 sm:grid-cols-[1fr_10rem_7rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || elevationValue === null) return;
          setError(undefined);
          add.mutate({ name: name.trim(), kind, elevation: elevationValue }, { onSuccess: () => { setName(''); setError(undefined); }, onError: setError });
        }}
      >
        <Field label={t('buildings.levels.newName')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Select label={t('buildings.levels.kind')} value={kind} onChange={(e) => setKind(e.target.value as BuildingLevelKind)}>
          {LEVEL_KINDS.map((k) => <option key={k} value={k}>{t(`buildings.levelKind.${k}`)}</option>)}
        </Select>
        <Field label={t('buildings.levels.elevation')} inputMode="decimal" value={elevation} onChange={(e) => setElevation(e.target.value)} error={elevationValue === null ? t('buildings.invalidNumber') : undefined} />
        <Button type="submit" disabled={!name.trim() || elevationValue === null} loading={add.isPending}>
          <Plus className="size-4" aria-hidden />
          {t('buildings.levels.add')}
        </Button>
      </form>
    </Card>
  );
}
