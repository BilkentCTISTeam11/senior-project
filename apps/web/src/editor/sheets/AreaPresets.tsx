import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { generatePreset, wallNames, type PresetKind, type PresetResult, type PresetRoom } from '@keyif/scene-engine';
import type { CeilingArea, RoomDocument, Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field, Select } from '../../components/ui/Field';
import { labelPoint } from '../polygonLabel';
import { wallNameText } from '../areaEdit/wallLabelText';
import type { ParsedLists } from './areaListDraft';

const P = 'editor.areaPreset';
const KINDS: readonly PresetKind[] = ['PELMET', 'ISLAND'];
const cmOf = (m: unknown) => (typeof m === 'number' && Number.isFinite(m) ? String(Math.round(m * 1000) / 10) : '');
/** Centimetres typed -> metres (mm precision); `null` unless a number above zero. */
const metres = (text: string): number | null => {
  const n = Number(text);
  return text.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 1000 : null;
};
/** An offset in centimetres (0 allowed, negative refused). */
const offsetMetres = (text: string): number | null => {
  const n = Number(text);
  return text.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 1000 : null;
};
const bboxMin = (polygon: readonly Vec2[]): Vec2 => [Math.min(...polygon.map((p) => p[0])), Math.min(...polygon.map((p) => p[1]))];
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The room a preset is generated for: the DRAFT lists (parsed), the outline, the stored wall ids. */
export function usePresetRoom(parsed: ParsedLists, floorPolygon: Vec2[], ceilingHeight: number, room: Pick<RoomDocument, 'walls'>): PresetRoom {
  return useMemo(
    () => ({
      floorPolygon,
      ceilingHeight,
      ceilingAreas: parsed.ceiling,
      raisedAreas: parsed.raised,
      ...(parsed.frame ? { ceilingFrame: parsed.frame } : {}),
      ...(room.walls ? { walls: room.walls } : {}),
    }),
    [parsed, floorPolygon, ceilingHeight, room.walls],
  );
}

/** The refusal text of a generator result: its own reason, or the first validator issue (the ceiling-area texts). */
function useRefusalText() {
  const { t } = useTranslation();
  return (result: Extract<PresetResult, { ok: false }>): string => {
    const issue = result.issues?.[0];
    if (issue) return t(`editor.ceilingArea.errors.${issue.code}`, { defaultValue: issue.message });
    return t(`${P}.errors.${result.reason}`, { defaultValue: result.message });
  };
}

/**
 * The walls a pelmet can name. `state`: `ok`; `notNumbered` (the room stores no wall ids); `shapeChanged` (the outline in the draft has a
 * different number of corners than the stored room, so the stored ids no longer describe it: save the shape first).
 */
function useWallOptions(room: Pick<RoomDocument, 'walls' | 'openings'>, floorPolygon: Vec2[]) {
  const { t } = useTranslation();
  return useMemo(() => {
    if (!room.walls?.length) return { state: 'notNumbered' as const, options: [] };
    if (room.walls.length !== floorPolygon.length) return { state: 'shapeChanged' as const, options: [] };
    const options = wallNames({ floorPolygon, openings: room.openings, walls: room.walls }).map((n) => ({ id: room.walls![n.index]!.id, label: wallNameText(t as never, n) }));
    return { state: 'ok' as const, options };
  }, [room.walls, room.openings, floorPolygon, t]);
}

/** The default centre of an island: the room's label point, moved off any island already there (0.3 m diagonal steps). */
function defaultIslandCentre(presetRoom: PresetRoom): Vec2 {
  const taken = presetRoom.ceilingAreas.flatMap((a) => (a.preset?.kind === 'ISLAND' && Array.isArray(a.preset.params.anchor) ? [a.preset.params.anchor as Vec2] : []));
  const base = labelPoint(presetRoom.floorPolygon);
  let at: Vec2 = [round3(base[0]), round3(base[1])];
  for (let i = 0; i < 12 && taken.some((p) => Math.hypot(p[0] - at[0], p[1] - at[1]) < 0.05); i++) at = [round3(at[0] + 0.3), round3(at[1] + 0.3)];
  return at;
}

/**
 * "Hazır şekil ekle": a kind select (Perde kovanı, Ada) and its fields in centimetres. The generator turns them into ordinary areas
 * of one group; a refusal shows its reason and adds nothing.
 */
export function PresetAdder({
  presetRoom,
  room,
  rowsOk,
  onAdd,
  onClose,
}: {
  presetRoom: PresetRoom;
  room: Pick<RoomDocument, 'walls' | 'openings'>;
  /** Every draft row parses (a preset is validated against the parsed draft). */
  rowsOk: boolean;
  onAdd: (areas: CeilingArea[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const refusalText = useRefusalText();
  const walls = useWallOptions(room, presetRoom.floorPolygon as Vec2[]);
  const min = useMemo(() => bboxMin(presetRoom.floorPolygon), [presetRoom.floorPolygon]);
  const [kind, setKind] = useState<PresetKind>('PELMET');
  const [wallId, setWallId] = useState('');
  const [fields, setFields] = useState(() => {
    const centre = defaultIslandCentre(presetRoom);
    return { depth: '18', drop: '20', width: '100', islandDepth: '100', islandDrop: '15', x: cmOf(centre[0] - min[0]), z: cmOf(centre[1] - min[1]) };
  });
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof fields) => (e: { target: { value: string } }) => {
    setError(null);
    setFields((f) => ({ ...f, [key]: e.target.value }));
  };
  const apply = () => {
    if (!rowsOk) return setError(t(`${P}.fixRows`));
    if (kind === 'PELMET' && walls.state !== 'ok') return setError(t(`${P}.${walls.state === 'shapeChanged' ? 'saveShapeFirst' : 'errors.PELMET_NO_WALL_IDS'}`));
    const params: Record<string, unknown> =
      kind === 'PELMET'
        ? { wallId: wallId || walls.options[0]?.id, depth: metres(fields.depth), drop: metres(fields.drop) }
        : { anchor: [offsetMetres(fields.x) === null ? null : round3(min[0] + offsetMetres(fields.x)!), offsetMetres(fields.z) === null ? null : round3(min[1] + offsetMetres(fields.z)!)], width: metres(fields.width), depth: metres(fields.islandDepth), drop: metres(fields.islandDrop) };
    const anchor = params.anchor as (number | null)[] | undefined;
    if (Object.values(params).some((v) => v === null) || anchor?.some((v) => v === null)) return setError(t(`${P}.invalidNumbers`));
    const result = generatePreset(kind, params, presetRoom);
    if (!result.ok) return setError(refusalText(result));
    setError(null);
    onAdd(result.areas);
  };
  return (
    <div className="space-y-3 rounded-xl border border-ink-200 p-3" data-testid="area-preset-adder">
      <Select label={t(`${P}.kind`)} value={kind} data-testid="area-preset-kind" onChange={(e) => { setError(null); setKind(e.target.value as PresetKind); }}>
        {KINDS.map((k) => (
          <option key={k} value={k}>{t(`${P}.${k}`)}</option>
        ))}
      </Select>
      {kind === 'PELMET' ? (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <Select className="col-span-2 min-w-0" label={t(`${P}.wall`)} value={wallId || walls.options[0]?.id || ''} data-testid="area-preset-wall" onChange={(e) => { setError(null); setWallId(e.target.value); }}>
            {walls.options.map((w) => (
              <option key={w.id} value={w.id}>{w.label}</option>
            ))}
          </Select>
          <Field className="min-w-0" label={t(`${P}.depth`)} type="number" inputMode="decimal" step="1" min="1" value={fields.depth} data-testid="area-preset-depth" onChange={set('depth')} />
          <Field className="min-w-0" label={t(`${P}.drop`)} type="number" inputMode="decimal" step="1" min="2" value={fields.drop} data-testid="area-preset-drop" onChange={set('drop')} />
        </div>
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <Field className="min-w-0" label={t(`${P}.width`)} type="number" inputMode="decimal" step="1" min="1" value={fields.width} data-testid="area-preset-width" onChange={set('width')} />
          <Field className="min-w-0" label={t(`${P}.depth`)} type="number" inputMode="decimal" step="1" min="1" value={fields.islandDepth} data-testid="area-preset-depth" onChange={set('islandDepth')} />
          <Field className="min-w-0" label={t(`${P}.drop`)} type="number" inputMode="decimal" step="1" min="2" value={fields.islandDrop} data-testid="area-preset-drop" onChange={set('islandDrop')} />
          <Field className="min-w-0" label={t(`${P}.offsetX`)} type="number" inputMode="decimal" step="1" min="0" value={fields.x} data-testid="area-preset-x" onChange={set('x')} />
          <Field className="min-w-0" label={t(`${P}.offsetZ`)} type="number" inputMode="decimal" step="1" min="0" value={fields.z} data-testid="area-preset-z" onChange={set('z')} />
        </div>
      )}
      {kind === 'PELMET' && walls.state === 'notNumbered' && <Alert tone="info">{t(`${P}.errors.PELMET_NO_WALL_IDS`)}</Alert>}
      {kind === 'PELMET' && walls.state === 'shapeChanged' && <Alert tone="info">{t(`${P}.saveShapeFirst`)}</Alert>}
      {error && <p role="alert" className="text-xs text-danger-600" data-testid="area-preset-error">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" className="min-h-11" data-testid="area-preset-apply" onClick={apply}>{t(`${P}.apply`)}</Button>
        <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={onClose}>{t('editor.areaList.cancel')}</Button>
      </div>
    </div>
  );
}

/**
 * The fields of a preset group row (in centimetres). The drop shown (and regenerated with) is the group's CURRENT member height, so the
 * row's height stepper and this field cannot drift apart; a regenerate writes it into `params.drop`. A change regenerates the members
 * (one draft step, via `onRegenerate`); a result the generator refuses shows its reason and leaves the draft as it was. "Yeniden üret"
 * regenerates from the stored params (it overwrites a manual edit of a member's shape). Disabled while a draft row does not parse (the
 * preset is validated against the parsed draft).
 */
export function PresetFields({
  groupId,
  preset,
  dropMetres,
  presetRoom,
  room,
  rowsOk,
  onRegenerate,
}: {
  groupId: string;
  preset: { kind: string; params: Record<string, unknown> };
  /** The group's current member height (metres), from the draft. */
  dropMetres: number | null;
  presetRoom: PresetRoom;
  room: Pick<RoomDocument, 'walls' | 'openings'>;
  rowsOk: boolean;
  onRegenerate: (areas: CeilingArea[], coalesce: string | null) => void;
}) {
  const { t } = useTranslation();
  const refusalText = useRefusalText();
  const walls = useWallOptions(room, presetRoom.floorPolygon as Vec2[]);
  const min = useMemo(() => bboxMin(presetRoom.floorPolygon), [presetRoom.floorPolygon]);
  const kind = preset.kind as PresetKind;
  const params: Record<string, unknown> = { ...preset.params, ...(dropMetres !== null ? { drop: dropMetres } : {}) };
  const anchor = Array.isArray(params.anchor) ? (params.anchor as Vec2) : null;
  const [error, setError] = useState<string | null>(null);
  // What was typed shows until the group's values change (an accepted regenerate, undo, redo, the stepper): then the fields follow them.
  // A refused value keeps its text (nothing changed), next to its reason.
  const signature = `${String(params.depth)}|${String(params.drop)}|${String(params.width)}|${String(anchor)}`;
  const [seen, setSeen] = useState(signature);
  const [typed, setTyped] = useState<{ key: string; text: string } | null>(null);
  if (seen !== signature) {
    setSeen(signature);
    setTyped(null);
  }
  const texts: Record<string, string> = {
    depth: cmOf(params.depth),
    drop: cmOf(params.drop),
    width: cmOf(params.width),
    x: anchor ? cmOf(anchor[0] - min[0]) : '',
    z: anchor ? cmOf(anchor[1] - min[1]) : '',
  };
  if (typed) texts[typed.key] = typed.text;
  const run = (next: Record<string, unknown>, coalesce: string | null) => {
    if (!rowsOk) return setError(t(`${P}.fixRows`));
    const result = generatePreset(kind, next, presetRoom, { groupId, replace: true });
    if (!result.ok) return setError(refusalText(result));
    setError(null);
    onRegenerate(result.areas, coalesce);
  };
  const edit = (key: 'depth' | 'drop' | 'width') => (e: { target: { value: string } }) => {
    const text = e.target.value;
    setTyped({ key, text });
    const value = metres(text);
    if (value === null) return setError(t(`${P}.invalidNumbers`));
    run({ ...params, [key]: value }, `preset:${groupId}:${key}`);
  };
  const editOffset = (index: 0 | 1) => (e: { target: { value: string } }) => {
    const text = e.target.value;
    setTyped({ key: index === 0 ? 'x' : 'z', text });
    const value = offsetMetres(text);
    if (value === null || !anchor) return setError(t(`${P}.invalidNumbers`));
    const next: Vec2 = [anchor[0], anchor[1]];
    next[index] = round3(min[index] + value);
    run({ ...params, anchor: next }, `preset:${groupId}:${index === 0 ? 'x' : 'z'}`);
  };
  if (kind !== 'PELMET' && kind !== 'ISLAND') return null;
  const wallKnown = walls.options.some((w) => w.id === params.wallId);
  return (
    <div className="space-y-2" data-testid="area-preset-fields" data-kind={kind}>
      <div className="grid min-w-0 grid-cols-2 gap-3">
        {kind === 'PELMET' ? (
          <Select className="col-span-2 min-w-0" label={t(`${P}.wall`)} value={String(params.wallId ?? '')} disabled={!rowsOk} data-testid="area-preset-wall" onChange={(e) => run({ ...params, wallId: e.target.value }, null)}>
            {!wallKnown && <option value={String(params.wallId ?? '')}>{t(`${P}.deletedWall`)}</option>}
            {walls.options.map((w) => (
              <option key={w.id} value={w.id}>{w.label}</option>
            ))}
          </Select>
        ) : (
          <Field className="min-w-0" label={t(`${P}.width`)} type="number" inputMode="decimal" step="1" min="1" value={texts.width} disabled={!rowsOk} data-testid="area-preset-width" onChange={edit('width')} />
        )}
        <Field className="min-w-0" label={t(`${P}.depth`)} type="number" inputMode="decimal" step="1" min="1" value={texts.depth} disabled={!rowsOk} data-testid="area-preset-depth" onChange={edit('depth')} />
        <Field className="min-w-0" label={t(`${P}.drop`)} type="number" inputMode="decimal" step="1" min="2" value={texts.drop} disabled={!rowsOk} data-testid="area-preset-drop" onChange={edit('drop')} />
        {kind === 'ISLAND' && anchor && (
          <>
            <Field className="min-w-0" label={t(`${P}.offsetX`)} type="number" inputMode="decimal" step="1" min="0" value={texts.x} disabled={!rowsOk} data-testid="area-preset-x" onChange={editOffset(0)} />
            <Field className="min-w-0" label={t(`${P}.offsetZ`)} type="number" inputMode="decimal" step="1" min="0" value={texts.z} disabled={!rowsOk} data-testid="area-preset-z" onChange={editOffset(1)} />
          </>
        )}
      </div>
      {!rowsOk && <p className="text-xs text-ink-500" data-testid="area-preset-fixrows">{t(`${P}.fixRows`)}</p>}
      {kind === 'PELMET' && walls.state === 'shapeChanged' && <p className="text-xs text-ink-500">{t(`${P}.saveShapeFirst`)}</p>}
      {error && <p role="alert" className="text-xs text-danger-600" data-testid="area-preset-error">{error}</p>}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="min-h-11"
        disabled={!rowsOk}
        data-testid="area-preset-regenerate"
        onClick={() => {
          setTyped(null);
          run(params, null);
        }}
      >
        {t(`${P}.regenerate`)}
      </Button>
    </div>
  );
}
