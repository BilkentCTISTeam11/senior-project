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
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items: [item] } as never, products: [table as never] });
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
    expect(text).not.toMatch(/3\.86 m|386 cm|2\.6\d m|266 cm/);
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
  expect(host.querySelector('[data-testid="item-spacing"]')!.textContent).toMatch(/^400 mm |^603 mm /);
  expect(host.querySelector('[data-testid="item-measurement"]')!.textContent).toBe('120 cm');
  act(() => root.unmount());
  root = createRoot(host);
  const cm = await show(overlay, { flag: '' });
  expect(cm).toContain('386 cm');
  expect(cm).not.toContain('mm');
});
