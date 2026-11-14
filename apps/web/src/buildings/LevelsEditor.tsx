import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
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

/** Parses a typed decimal ("2,8" or "2.8"); null when it is not a finite number. */
export const parseNumber = (raw: string): number | null => {
  const text = raw.trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null; // plain decimals only: no 1e3, 0x10, Infinity
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

function LevelRow({ buildingId, level, first, last, onMove, onError }: {
  buildingId: string;
  level: BuildingLevel;
  first: boolean;
  last: boolean;
  onMove: (dir: -1 | 1) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const patch = usePatchLevel(buildingId);
  const remove = useDeleteLevel(buildingId);
  const [name, setName] = useState(level.name);
  const [kind, setKind] = useState<BuildingLevelKind>(level.kind);
  const [elevation, setElevation] = useState(String(level.elevation));
  const elevationValue = parseNumber(elevation);
  const dirty = name.trim() !== level.name || kind !== level.kind || elevationValue !== level.elevation;
  const valid = name.trim().length > 0 && elevationValue !== null;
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
          onClick={() => patch.mutate({ levelId: level.id, body: { name: name.trim(), kind, elevation: elevationValue! } }, { onError })}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="secondary" disabled={first} aria-label={t('buildings.levels.moveUp', { name: level.name })} onClick={() => onMove(-1)}>
          <ArrowUp className="size-4" aria-hidden />
        </Button>
        <Button size="sm" variant="secondary" disabled={last} aria-label={t('buildings.levels.moveDown', { name: level.name })} onClick={() => onMove(1)}>
          <ArrowDown className="size-4" aria-hidden />
        </Button>
        <Button size="sm" variant="ghost" loading={remove.isPending} aria-label={t('buildings.levels.delete', { name: level.name })}
          onClick={() => remove.mutate(level.id, { onError })}>
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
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

  const move = (index: number, dir: -1 | 1) => {
    const ids = sorted.map((l) => l.id);
    const other = index + dir;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    setError(undefined);
    order.mutate(ids, { onError: setError });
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
            first={i === 0} last={i === sorted.length - 1} onMove={(dir) => move(i, dir)} onError={setError} />
        ))}
      </ul>
      <form
        className="grid items-end gap-2 sm:grid-cols-[1fr_10rem_7rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || elevationValue === null) return;
          setError(undefined);
          add.mutate({ name: name.trim(), kind, elevation: elevationValue }, { onSuccess: () => setName(''), onError: setError });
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
