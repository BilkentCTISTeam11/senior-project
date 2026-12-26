// @vitest-environment jsdom
/** docs/tasks/pro/PRO-V2-14-mm-input.md section 7, PR 3a: lengths of the room on the plan and in 3D in the chosen unit; products stay in cm. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { meQueryKey } from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import { useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';
import { NO_MEASUREMENTS } from './measure';
import { oak } from './surfaceProducts.fixtures';
import { ItemMeasurement, RoomMeasurements, SpacingLines } from './three/MeasurementOverlay';

vi.mock('@react-three/fiber', () => ({ useFrame: () => undefined, useThree: () => ({ camera: new PerspectiveCamera() }) }));
vi.mock('@react-three/drei', () => ({ Html: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('./three/DimensionLine', () => ({ DimensionLine: ({ label, testId }: { label: string; testId: string }) => <i data-testid={testId}>{label}</i> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const table = { ...oak, id: 'table', kind: 'OBJECT' as const, width: 1.2, depth: 0.8, height: 0.75, anchorType: 'FLOOR' as const, variants: [], surface: null };
const item = { id: 'a', productId: 'table', anchor: 'FLOOR' as const, position: { x: 1, y: 0, z: 1.003 }, rotationY: 0 };
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.655, floorPolygon: [[0, 0], [3.857, 0], [3.857, 4], [0, 4]], openings: [] });
let root: Root;
let host: HTMLElement;
let account = 0;
const show = async (what: ReactNode, { flag = '1', pro = true } = {}) => {
  vi.stubEnv('VITE_MM_INPUT', flag);
  const id = `labels-${account++}`;
  useAuthStore.setState({ principal: { id, email: `${id}@test.local`, role: 'USER' } as never });
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  qc.setQueryData(meQueryKey, { entitlements: { proTools: pro } });
  await act(async () => root.render(<QueryClientProvider client={qc}>{what}</QueryClientProvider>));
  return host.textContent ?? '';
};
const measuring = (on: boolean) => useEditorStore.setState({ measurements: on ? { ...NO_MEASUREMENTS, room: true, dimensions: true, spacing: true } : NO_MEASUREMENTS });

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // R3F intrinsics are inert DOM elements here
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items: [item, { ...item, id: 'b', position: { x: 3.0036, y: 0, z: 1.003 } }] } as never, products: [table as never] });
  useEditorStore.setState({ hoveredItemId: 'a', selectedId: 'a', presenting: false, dragging: false } as never);
  measuring(true);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  measuring(false);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  useAuthStore.setState({ principal: null });
});

it('the plan says mm with mm chosen, whether the measurements are switched on or not', async () => {
  for (const on of [true, false]) {
    measuring(on);
    const text = await show(<FloorPlanView />);
    expect(text).toContain('3857 mm');
    expect(text).toContain('2655 mm');
    expect(text).toMatch(/· 400 mm duvar/);
    expect(text).toMatch(/· 804 mm /);
    expect(text.replace(/120×80×75 cm/g, '')).not.toMatch(/\d (m|cm)\b(?!²)/);
  }
});

it.each([['without Pro', { pro: false }], ['with the flag off', { flag: '' }]] as const)('%s the plan stays as it was: metres, or cm while measuring', async (_name, who) => {
  expect(await show(<FloorPlanView />, who)).toMatch(/386 cm.*266 cm/s);
  measuring(false);
  expect(await show(<FloorPlanView />, who)).toMatch(/3\.86 m.*2\.6\d m/s);
});

it('in 3D the walls, the ceiling and the spacing are in the unit, a product is in cm', async () => {
  const overlay = <><RoomMeasurements room={room} mode={'TOP_DOWN' as never} /><SpacingLines /><ItemMeasurement item={item as never} product={table as never} selected hovered={false} /></>;
  const mm = await show(overlay);
  expect(mm).toContain('3857 mm');
  expect(mm).toContain('2655 mm');
  // To the wall and to the neighbour.
  expect([...host.querySelectorAll('[data-testid="item-spacing"]')].map((e) => e.textContent)).toEqual([expect.stringMatching(/^400 mm /), '804 mm']);
  expect(host.querySelector('[data-testid="item-measurement"]')!.textContent).toBe('120 cm');
  act(() => root.unmount());
  root = createRoot(host);
  const cm = await show(overlay, { flag: '' });
  expect(cm).toContain('386 cm');
  expect(cm).not.toContain('mm');
});

it('mm are rounded to the nearest', async () => {
  const [a, b] = [3.8574, 3.8576];
  useEditorStore.setState({ room: { ...room, floorPolygon: [[0, 0], [a, 0], [b, 4], [0, 4]] } });
  const text = await show(<FloorPlanView />);
  expect(text).toContain('3857 mm');
  expect(text).toContain('3858 mm');
});

it('a length in mm runs along its wall in the plan, never upside down; in cm it stays level', async () => {
  // Two level walls, two slanted ones.
  useEditorStore.setState({ room: { ...room, floorPolygon: [[0, 0], [4, 0], [5, 4], [0, 4]] } });
  const turns = () => Object.fromEntries([...host.querySelectorAll('text')].filter((text) => /^\d+(\.\d+)? (mm|cm|m)$/.test(text.textContent ?? '') && text.getAttribute('font-size') === '0.22')
    .map((text) => [text.textContent, text.getAttribute('transform')?.match(/^rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)$/)?.slice(1).map(Number) ?? null]));
  await show(<FloorPlanView />);
  const mm = turns();
  expect(Object.keys(mm)).toEqual(['4000 mm', '4123 mm', '5000 mm']);
  expect(mm['4000 mm']![0]).toBeCloseTo(-90); // the upright wall of 4 m comes last; the level one is looked at below
  expect(mm['4123 mm']![0]).toBeCloseTo(75.96, 1);
  expect(mm['5000 mm']![0]).toBeCloseTo(0);
  for (const text of host.querySelectorAll('text[transform]')) expect(text.getAttribute('transform')).toContain(` ${text.getAttribute('x')} ${text.getAttribute('y')})`);
  act(() => root.unmount()); // another account: a mounted query keeps its first client
  root = createRoot(host);
  await show(<FloorPlanView />, { pro: false });
  expect(Object.keys(turns())).toEqual(['400 cm', '412 cm', '500 cm']);
  expect(Object.values(turns())).toEqual([null, null, null]);
});
