import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { PLAN_EXPORT_NOTICE } from '@keyif/scene-engine';
import { HomeAreaTableCard } from '../capture/HomeAreaTableCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import i18n from '../i18n';

const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, floorPolygon: poly, openings: [], structures: [], structureOpenings: [], ceilingHeight: 2.6 }, ...extra,
});
// Koridor 6 x 4 (24 m2), Merdiven holu 2 x 2 apart (4 m2), Teras outdoor 3 x 2 (6 m2), and a nested closet inside the corridor (1 m2).
const home = () => ({
  id: 'h1', name: 'Evim', levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [
    space('s-a', 'Koridor', rect(6, 4)),
    space('s-b', 'Hol', rect(2, 2), { kind: 'STAIR_HALL', x: 10 }),
    space('s-c', 'Teras', rect(3, 2), { kind: 'OUTDOOR', x: 20 }),
    space('s-d', 'Dolap', rect(1, 1), { x: 1, z: 1 }),
  ],
  connections: [],
}) as unknown as HomeDetail;

beforeEach(async () => { await i18n.changeLanguage('tr'); });
afterEach(async () => { await cleanup(); });

describe('HomeAreaTableCard (P3-8c-1b)', () => {
  it('is collapsed by default and the toggle exposes the expanded state', async () => {
    const screen = await render(<HomeAreaTableCard home={home()} />);
    expect(screen.queryByTestId('home-area-table')).toBeNull();
    const toggle = screen.getByTestId('home-area-table-toggle');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await fireEvent.press(toggle);
    expect(screen.getByTestId('home-area-table')).toBeTruthy();
    expect(screen.getByTestId('home-area-table-toggle').props.accessibilityState).toEqual({ expanded: true });
  });
  it('groups the rooms with subtotals, a total that leaves out open areas and nested rooms, the notice and the net label', async () => {
    const screen = await render(<HomeAreaTableCard home={home()} />);
    await fireEvent.press(screen.getByTestId('home-area-table-toggle'));
    expect(screen.getByText('İç mekân')).toBeTruthy();
    expect(screen.getByText('Açık alan')).toBeTruthy();
    expect(screen.getByText('Merdiven ve sirkülasyon')).toBeTruthy();
    expect(screen.getByTestId('home-area-subtotal-INDOOR')).toHaveTextContent('İç mekân ara toplam: 24,00 m²');
    expect(screen.getByTestId('home-area-subtotal-OUTDOOR')).toHaveTextContent('Açık alan ara toplam: 6,00 m²');
    expect(screen.getByTestId('home-area-subtotal-CIRCULATION')).toHaveTextContent('Merdiven ve sirkülasyon ara toplam: 4,00 m²');
    // 24 + 4: the open area and the nested closet (1 m2) are not in it; 3 of 4 rooms counted in ... all four are placed.
    expect(screen.getByTestId('home-area-total')).toHaveTextContent('Toplam (yerleştirilmiş 4/4 oda): 28,00 m²');
    expect(screen.getByTestId('home-area-row-s-d')).toHaveTextContent(/1,00/);
    expect(screen.getByTestId('home-area-row-s-d')).toHaveTextContent(/toplama dahil değil/);
    expect(screen.getByTestId('home-area-row-s-a')).toHaveTextContent(/Net h \(m\): 2,60/);
    expect(screen.getByTestId('home-area-notice')).toHaveTextContent(PLAN_EXPORT_NOTICE);
    expect(screen.getAllByText(/taramadan net alan/).length).toBeGreaterThan(0);
  });
  it('localizes totals, notes and headings in English', async () => {
    await i18n.changeLanguage('en');
    const screen = await render(<HomeAreaTableCard home={home()} />);
    expect(screen.getByText('Area table')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-area-table-toggle'));
    expect(screen.getByTestId('home-area-subtotal-INDOOR')).toHaveTextContent('Indoor subtotal: 24.00 m²');
    expect(screen.getByTestId('home-area-total')).toHaveTextContent('Total (4/4 rooms placed): 28.00 m²');
    expect(screen.getByTestId('home-area-row-s-d')).toHaveTextContent(/excluded from the total/);
  });
});
