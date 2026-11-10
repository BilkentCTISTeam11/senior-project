import type { Category } from '@keyif/api-client';
import { fireEvent, render } from '@testing-library/react-native';
import { useState } from 'react';
import { CategoryFilters } from '../catalog/CategoryFilters';
import i18n from '../i18n';

const node = (slug: string, productCount: number, children: Category[] = []): Category => ({
  id: slug, slug, name: slug, nameEn: slug, depth: 0, productCount, children, roomTypes: [],
});
const categories = [
  node('seating', 2, [node('sofas', 2), node('empty-chair', 0)]),
  node('lighting', 1, [node('lamps', 1)]),
  node('empty-root', 0, [node('empty-child', 0)]),
];
function Filters({ initial }: { initial?: string }) {
  const [category, setCategory] = useState(initial);
  return <CategoryFilters categories={categories} category={category} onChange={setCategory} />;
}
beforeAll(async () => { await i18n.changeLanguage('en'); });

it('shows only non-empty roots until a root is chosen', async () => {
  const screen = await render(<Filters />);
  expect(screen.queryByText('empty-root')).toBeNull();
  expect(screen.queryByText('sofas')).toBeNull();
  await fireEvent.press(screen.getByText('seating'));
  expect(screen.getByText('sofas')).toBeTruthy();
  expect(screen.queryByText('empty-chair')).toBeNull();
  expect(screen.queryByText('lamps')).toBeNull();
});
it('keeps the root row and uses one slug when moving between child, root and all', async () => {
  const onChange = jest.fn();
  const screen = await render(<CategoryFilters categories={categories} category="sofas" onChange={onChange} />);
  expect(screen.getByRole('button', { name: 'seating' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByRole('button', { name: 'sofas' }).props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getByText('sofas'));
  expect(onChange).toHaveBeenLastCalledWith('seating');
  await fireEvent.press(screen.getByText('lighting'));
  expect(onChange).toHaveBeenLastCalledWith('lighting');
  await fireEvent.press(screen.getByText('All'));
  expect(onChange).toHaveBeenLastCalledWith(undefined);
});
it('replaces the children row when switching roots and clears it with All', async () => {
  const screen = await render(<Filters initial="sofas" />);
  await fireEvent.press(screen.getByText('lighting'));
  expect(screen.queryByText('sofas')).toBeNull();
  expect(screen.getByText('lamps')).toBeTruthy();
  await fireEvent.press(screen.getByText('All'));
  expect(screen.queryByText('lamps')).toBeNull();
});
it('resolves an incoming deeper category to its root', async () => {
  const screen = await render(<CategoryFilters categories={[node('root', 1, [node('child', 1, [node('leaf', 1)])])]} category="leaf" onChange={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'root' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByText('child')).toBeTruthy();
});
it('CV2-22: shows a third row of depth-2 leaves once their group is selected, and steps back to the group', async () => {
  const tree = [
    node('ticari-mekan', 3, [
      node('kafe-restoran', 2, [node('banket', 2), node('thin-leaf', 0)]),
      node('spor-salonu', 1, [node('kardiyo-aleti', 1)]),
    ]),
  ];
  const onChange = jest.fn();
  const screen = await render(<CategoryFilters categories={tree} category="ticari-mekan" onChange={onChange} />);
  expect(screen.getByText('kafe-restoran')).toBeTruthy();
  expect(screen.queryByText('banket')).toBeNull();
  await screen.rerender(<CategoryFilters categories={tree} category="kafe-restoran" onChange={onChange} />);
  expect(screen.getByText('banket')).toBeTruthy();
  expect(screen.queryByText('thin-leaf')).toBeNull();
  expect(screen.queryByText('kardiyo-aleti')).toBeNull();
  await fireEvent.press(screen.getByText('banket'));
  expect(onChange).toHaveBeenLastCalledWith('banket');
  await screen.rerender(<CategoryFilters categories={tree} category="banket" onChange={onChange} />);
  expect(screen.getByRole('button', { name: 'ticari-mekan' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByRole('button', { name: 'kafe-restoran' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByRole('button', { name: 'banket' }).props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getByText('banket'));
  expect(onChange).toHaveBeenLastCalledWith('kafe-restoran');
});
