import { fireEvent, render } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import type * as ReactNative from 'react-native';
import { FamilyPicker } from '../catalog/FamilyPicker';
import { FAMILY, FAMILY_MEMBERS, member, setLanguage } from './helpers/familyFixtures';

jest.mock('../api/client', () => ({ client: {} }));

jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Image: (props: ComponentProps<typeof View>) => <View {...props} /> };
});

const open = (onSelect = jest.fn(), over: Partial<ComponentProps<typeof FamilyPicker>> = {}) =>
  render(<FamilyPicker family={FAMILY} selectedId="m-gri" onSelect={onSelect} {...over} />);

describe('FamilyPicker', () => {
  it.each([
    ['tr', 'Renk · Malzeme · Boyut'],
    ['en', 'Colour · Material · Size'],
  ])('headlines the union axis in %s', async (language, heading) => {
    await setLanguage(language as 'tr' | 'en');
    const screen = await open();
    expect(screen.getByText(heading)).toBeTruthy();
    // The group container stays non-accessible so each radio is focusable on its own; role and name live on the container.
    expect(screen.getByTestId('family-picker-group').props).toMatchObject({ accessibilityRole: 'radiogroup', accessibilityLabel: heading });
    expect(screen.getByRole('header', { name: heading })).toBeTruthy();
  });

  it('uses the generic heading for an OTHER family and a size-only heading', async () => {
    await setLanguage('tr');
    expect((await render(<FamilyPicker family={{ ...FAMILY, axis: 'OTHER' }} selectedId="m-gri" onSelect={jest.fn()} />)).getByText('Seçenekler')).toBeTruthy();
    expect((await render(<FamilyPicker family={{ ...FAMILY, axis: 'MATERIAL_SIZE' }} selectedId="m-gri" onSelect={jest.fn()} />)).getByText('Malzeme · Boyut')).toBeTruthy();
  });

  it('renders every option as a radio with the label in its accessible name and marks only the selected one', async () => {
    await setLanguage('tr');
    const screen = await open();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(screen.getByRole('radio', { name: /^Gri/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Bej/ })).not.toBeChecked();
    // VoiceOver has no radio trait and speaks `selected`; TalkBack speaks `checked`: both are set
    expect(screen.getByTestId('family-option-sofa-gri').props.accessibilityState).toMatchObject({ checked: true, selected: true });
    expect(screen.getByTestId('family-option-sofa-bej').props.accessibilityState).toMatchObject({ checked: false, selected: false });
    // the unselected boundary is dark enough (ink-500, 4.5:1 on white; the lighter ink-200 was 1.5:1)
    expect(screen.getByTestId('family-option-sofa-bej')).toHaveStyle({ borderColor: '#7d746a', borderWidth: 1 });
    // selected = ring + check, not colour alone
    expect(screen.getByTestId('family-check-sofa-gri')).toBeTruthy();
    expect(screen.queryByTestId('family-check-sofa-bej')).toBeNull();
    expect(screen.getByTestId('family-option-sofa-gri')).toHaveStyle({ borderColor: '#5b7f5e', borderWidth: 2 });
  });

  it('keeps a photo chip readable: label with the mount phrase is the accessible name, the thumbnail is hidden from it', async () => {
    await setLanguage('tr');
    const screen = await open();
    const photo = screen.getByTestId('family-option-sofa-foto');
    expect(photo.props.accessibilityLabel.startsWith('Seçenek 5 · duvara monte')).toBe(true);
    expect(photo).toBeVisible();
    expect(screen.getByText('Seçenek 5 · duvara monte')).toBeTruthy();
  });

  it('reads size only on size axes and the price difference against the selected option', async () => {
    await setLanguage('tr');
    const screen = await open();
    expect(screen.getByTestId('family-option-sofa-buyuk').props.accessibilityLabel).toBe('460 cm, 460 × 88 × 84 cm, +41.000 ₺');
    expect(screen.getByTestId('family-option-sofa-bej').props.accessibilityLabel).toBe('Bej'); // same price, colour axis: no extra text
    expect(screen.getByTestId('family-option-sofa-deri').props.accessibilityLabel).toBe('Deri, +6.000 ₺');
    await setLanguage('en');
    const english = await render(<FamilyPicker family={FAMILY} selectedId="m-buyuk" onSelect={jest.fn()} />);
    expect(english.getByTestId('family-option-sofa-gri').props.accessibilityLabel).toBe('Gri, −₺41,000');
  });

  it('gives every option a 44 pt touch target', async () => {
    const screen = await open();
    for (const radio of screen.getAllByRole('radio')) expect(radio).toHaveStyle({ minHeight: 44, minWidth: 44 });
  });

  it('selects an option by tap, ignores the selected one and an unavailable one (which is announced)', async () => {
    await setLanguage('tr');
    const onSelect = jest.fn();
    const family = { ...FAMILY, members: [...FAMILY_MEMBERS, member({ productId: 'm-yok', slug: 'sofa-yok', label: 'Yeşil' })].map((m) => (m.productId === 'm-yok' ? { ...m, available: false } : m)) };
    const screen = await render(<FamilyPicker family={family} selectedId="m-gri" onSelect={onSelect} />);
    await fireEvent.press(screen.getByTestId('family-option-sofa-gri'));
    await fireEvent.press(screen.getByTestId('family-option-sofa-yok'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('family-option-sofa-yok').props.accessibilityLabel).toBe('Yeşil, Şu an yok');
    expect(screen.getByTestId('family-option-sofa-yok')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('family-option-sofa-bej'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ productId: 'm-bej', slug: 'sofa-bej' }));
  });

  it('drops non-picker (future MOUNT) members and renders nothing below two options', async () => {
    const mount = member({ productId: 'm-mnt', slug: 'sofa-mnt', label: 'Duvar', axis: 'MOUNT' as never });
    const screen = await render(<FamilyPicker family={{ ...FAMILY, members: [...FAMILY_MEMBERS, mount] }} selectedId="m-gri" onSelect={jest.fn()} />);
    expect(screen.queryByTestId('family-option-sofa-mnt')).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    const lone = await render(<FamilyPicker family={{ ...FAMILY, members: [FAMILY_MEMBERS[0]!, mount] }} selectedId="m-gri" onSelect={jest.fn()} />);
    expect(lone.queryByTestId('family-picker')).toBeNull();
  });

  it('marks the group busy while the chosen option loads', async () => {
    const screen = await open(jest.fn(), { busy: true });
    expect(screen.getByTestId('family-picker-group').props.accessibilityState).toEqual({ busy: true });
  });

  it('chooses the chip by the API chip field, not by the label text', async () => {
    const tricky = [
      member({ productId: 'a', slug: 'a', label: 'Kırmızı', chip: 'text', colourHex: null, axis: 'OTHER' }), // a colour word on a text chip
      member({ productId: 'b', slug: 'b', label: 'Seçenek 2', chip: 'colour', colourHex: '#ff0000' }),
    ];
    const screen = await render(<FamilyPicker family={{ id: 'f', axis: 'OTHER', members: tricky }} selectedId="a" onSelect={jest.fn()} />);
    expect(screen.queryByTestId('family-dot-a')).toBeNull();
    expect(screen.getByTestId('family-dot-b')).toHaveStyle({ backgroundColor: '#ff0000' });
    expect(screen.queryByTestId('family-photo-a')).toBeNull();
  });
});
