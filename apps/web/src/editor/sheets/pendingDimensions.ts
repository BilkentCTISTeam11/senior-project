import { wallsOf } from '@keyif/scene-engine';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { type TFunction } from 'i18next';

/** One pending change of the "Ölçüler" tab. `before` is null where there is only a word to say (added, removed, changed). */
export interface DimensionChange {
  key: string;
  label: string;
  before: string | null;
  after: string;
}

export function formatMetres(language: string, m: number): string {
  return m.toLocaleString(language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const P = 'editor.dimensionChanges';
/** The fields show whole centimetres: a smaller difference is not a change. */
const differs = (a: number, b: number) => Math.round(a * 100) !== Math.round(b * 100);

/** JSON with sorted keys, `null` and absent alike: a stored value and its re-parsed twin compare equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

const spanOf = (polygon: readonly Vec2[], axis: 0 | 1) =>
  Math.max(...polygon.map((p) => p[axis])) - Math.min(...polygon.map((p) => p[axis]));

type Entry = { id: string } & Record<string, unknown>;

/** What saving `next` would change of `saved`, in the order of the form. `rect`: the form edits width/depth, not walls. */
export function dimensionChanges(
  t: TFunction,
  language: string,
  saved: RoomDocument,
  next: RoomDocument,
  { rect, name }: { rect: boolean; name?: { before: string; after: string } },
): DimensionChange[] {
  const out: DimensionChange[] = [];
  const word = (key: string, label: string, what: 'added' | 'removed' | 'edited') =>
    out.push({ key, label, before: null, after: t(`${P}.${what}`) });
  const metres = (key: string, label: string, before: number, after: number) => {
    if (differs(before, after)) out.push({ key, label, before: formatMetres(language, before), after: `${formatMetres(language, after)} m` });
  };

  if (name && name.before !== name.after) out.push({ key: 'name', label: t(`${P}.name`), ...name });
  if (rect) {
    metres('width', t(`${P}.width`), spanOf(saved.floorPolygon, 0), spanOf(next.floorPolygon, 0));
    metres('depth', t(`${P}.depth`), spanOf(saved.floorPolygon, 1), spanOf(next.floorPolygon, 1));
  } else {
    const walls = wallsOf(next.floorPolygon);
    wallsOf(saved.floorPolygon).forEach((wall, i) => {
      if (walls[i]) metres(`wall-${i}`, t('editor.ceilingStep.wallOption', { n: i + 1 }), wall.length, walls[i].length);
    });
  }
  metres('ceiling', t(`${P}.ceiling`), saved.ceilingHeight, next.ceilingHeight);

  /** Added, removed, and per changed measure one line; a change none of `measures` shows is one "changed" line. */
  const list = (
    prefix: string,
    before: readonly Entry[],
    after: readonly Entry[],
    labelOf: (entry: Entry, all: readonly Entry[]) => string,
    measures: readonly (readonly [field: string, attr: string])[],
  ) => {
    for (const old of before) {
      const now = after.find((e) => e.id === old.id);
      const label = labelOf(old, before);
      if (!now) word(`${prefix}-${old.id}`, label, 'removed');
      else if (canonical(now) !== canonical(old)) {
        const count = out.length;
        for (const [field, attr] of measures) {
          if (typeof old[field] === 'number' && typeof now[field] === 'number')
            metres(`${prefix}-${old.id}-${field}`, `${label} ${t(`${P}.attr.${attr}`)}`, old[field], now[field]);
        }
        if (out.length === count) word(`${prefix}-${old.id}`, label, 'edited');
      }
    }
    for (const now of after) if (!before.some((e) => e.id === now.id)) word(`${prefix}-${now.id}`, labelOf(now, after), 'added');
  };

  list(
    'opening',
    saved.openings as unknown as Entry[],
    next.openings as unknown as Entry[],
    // "Pencere 2": counted among its own type.
    (entry, all) => `${t(`editor.openingTypes.${String(entry.type)}`)} ${all.filter((e) => e.type === entry.type).indexOf(entry) + 1}`,
    [['width', 'width'], ['height', 'height'], ['sillHeight', 'sill'], ['offset', 'offset']],
  );
  const areaMeasures = [['x', 'x'], ['z', 'z'], ['width', 'width'], ['depth', 'depth']] as const;
  const numbered = (key: string) => (entry: Entry, all: readonly Entry[]) => t(`${P}.${key}`, { n: all.indexOf(entry) + 1 });
  list('raised', saved.raisedAreas as unknown as Entry[], next.raisedAreas as unknown as Entry[], numbered('raised'), [...areaMeasures, ['elevation', 'elevation']]);
  list('dropped', saved.ceilingAreas as unknown as Entry[], next.ceilingAreas as unknown as Entry[], numbered('dropped'), [...areaMeasures, ['elevation', 'drop']]);
  const frame = (room: RoomDocument) => (room.ceilingFrame ? [{ id: 'frame', ...room.ceilingFrame }] : []);
  list('frame', frame(saved), frame(next), () => t(`${P}.frame`), [['width', 'border'], ['elevation', 'drop']]);
  return out;
}
