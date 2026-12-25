import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import i18n from '../i18n';
import { FloorPlanSvg } from './FloorPlanSvg';

const floorPolygon: Vec2[] = [[0, 0], [30, 0], [30, 3.857], [0, 3.857]];
const document = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] } as RoomDocument;
const draw = (props: Partial<Parameters<typeof FloorPlanSvg>[0]> = {}) => renderToStaticMarkup(<FloorPlanSvg document={document} width={600} height={400} showDimensions {...props} />);
const texts = (markup: string) => [...markup.matchAll(/<text x="([^"]+)"[^>]*text-anchor="(\w+)"[^>]*>([^<]+)</g)].map((m) => ({ x: Number(m[1]), anchor: m[2], text: m[3] }));

beforeAll(async () => { await i18n.changeLanguage('tr'); });

it('without a unit lengths are metres with two decimals, centred beside their wall as before', () => {
  expect(texts(draw())).toEqual([
    { x: 300, anchor: 'middle', text: '30.00 m' }, { x: 576, anchor: 'middle', text: '3.86 m' },
    { x: 300, anchor: 'middle', text: '30.00 m' }, { x: 24, anchor: 'middle', text: '3.86 m' },
  ]);
  expect(draw()).not.toMatch(/data-marked|dasharray/);
});

it('with a unit each length names it, stands beside its wall and not on it, and fits the sheet', () => {
  expect(texts(draw({ lengthUnit: 'cm' })).map((t) => t.text)).toEqual(['3000 cm', '385,7 cm', '3000 cm', '385,7 cm']);
  const mm = texts(draw({ lengthUnit: 'mm' }));
  expect(mm.map((t) => [t.anchor, t.text])).toEqual([['middle', '30000 mm'], ['start', '3857 mm'], ['middle', '30000 mm'], ['end', '3857 mm']]);
  expect(mm[1]!.x).toBeLessThanOrEqual(600 - 60);
  expect(mm[3]!.x).toBeGreaterThanOrEqual(60);
});

it('marks the chosen wall and the ones of a refused length; a wall with a fault stays red', () => {
  const walls = [...draw({ highlightEdges: [1], markedWalls: [{ index: 1, as: 'chosen' }, { index: 2, as: 'refused' }] }).matchAll(/<line [^>]*class="(stroke[^"]*)"[^>]*>/g)].map((m) => m[0]);
  expect(walls.map((w) => /data-marked="(\w+)"/.exec(w)?.[1] ?? null)).toEqual([null, 'chosen', 'refused', null]);
  expect(walls.map((w) => w.includes('stroke-danger-600'))).toEqual([false, true, true, false]);
});
