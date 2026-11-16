import type { TFunction } from 'i18next';
import { createWallIndex, labelsFor, type HandleLabels, type WallName, type WallNameRoom } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';

/**
 * LV-8b §2: the engine returns structured labels (wall, kind, cm); this turns them into the `editor.wallName.*` strings:
 * "Pencere duvarından 120 cm", "Kapı duvarından (Duvar 3) 120 cm", "3. duvardan 120 cm", on a wall "Pencere duvarında, kapı
 * duvarından 80 cm", on a corner "Pencere duvarı ile kapı duvarı köşesi".
 */
const P = 'editor.wallName';

const fromKey = (n: WallName) => (n.kind && !n.numberOnly ? `from${n.kind[0]!.toUpperCase()}${n.kind.slice(1)}${n.numbered ? 'N' : ''}` : 'fromNumbered');
const onKey = (n: WallName) => (n.kind && !n.numberOnly ? `on${n.kind[0]!.toUpperCase()}${n.kind.slice(1)}${n.numbered ? 'N' : ''}` : 'onNumbered');
const nameKey = (n: WallName) => (n.kind && !n.numberOnly ? `name${n.kind[0]!.toUpperCase()}${n.kind.slice(1)}${n.numbered ? 'N' : ''}` : 'nameNumbered');

export const fromText = (t: TFunction, n: WallName, cm: number): string => t(`${P}.${fromKey(n)}`, { n: n.number, cm });
export const wallNameText = (t: TFunction, n: WallName): string => t(`${P}.${nameKey(n)}`, { n: n.number });

/** The label lines of one handle (one for an on-wall point, one or two for an interior point, one for a corner). */
export function labelLines(t: TFunction, hl: HandleLabels): string[] {
  if (hl.kind === 'interior') return hl.labels.map((l) => fromText(t, l.name, l.cm));
  if (hl.kind === 'corner') return [t(`${P}.corner`, { a: wallNameText(t, hl.walls[0]), b: wallNameText(t, hl.walls[1]) })];
  const host = t(`${P}.${onKey(hl.host)}`, { n: hl.host.number });
  return [hl.along ? t(`${P}.onWall`, { host, along: fromText(t, hl.along.name, hl.along.cm) }) : host];
}

/** `wallLabels` of the step picker: the named distances of a point on `room`'s outline (one string, lines joined with " · "). */
export function makeWallLabeler(t: TFunction, room: WallNameRoom): (p: Vec2) => string {
  const index = createWallIndex(room);
  return (p) => labelLines(t, labelsFor(index, p)).join(' · ');
}
