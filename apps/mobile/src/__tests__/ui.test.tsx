import '../i18n';
import { fireEvent, render } from '@testing-library/react-native';
import { Button, Checkbox, Field, ListRow, useToastStore } from '../ui';

it('renders button variants and handles presses', async () => {
  const onPress = jest.fn();
  for (const variant of ['primary', 'secondary', 'ghost', 'danger'] as const) {
    const screen = await render(<Button variant={variant} onPress={onPress}>Action</Button>);
    const button = screen.getByRole('button');
    await fireEvent.press(button);
    await screen.unmount();
  }
  expect(onPress).toHaveBeenCalledTimes(4);
});

it('includes ListRow meta in its accessible name, starting with the visible title', async () => {
  const screen = await render(<ListRow title="Room scan consent" meta="Withdraw" onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Room scan consent, Withdraw' })).toBeTruthy();
  await screen.rerender(<ListRow title="Account information" onPress={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Account information' })).toBeTruthy();
});

it('exposes a decorative language checkmark through selection state instead of its name', async () => {
  const screen = await render(<ListRow title="English" meta="✓" metaIsDecorative accessibilityState={{ selected: true }} onPress={jest.fn()} />);
  const row = screen.getByRole('button', { name: 'English' });
  expect(row.props.accessibilityState).toEqual({ selected: true });
  expect(screen.queryByRole('button', { name: /✓/ })).toBeNull();
  const mark = screen.getByText('✓', { includeHiddenElements: true });
  expect(mark.props.accessibilityElementsHidden).toBe(true);
  expect(mark.props.style.color).toBe('#4f4840');
});

it('blocks disabled and loading buttons', async () => {
  const onPress = jest.fn();
  const disabled = await render(<Button disabled onPress={onPress}>Disabled</Button>);
  expect(disabled.getByRole('button').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(disabled.getByRole('button'));
  await disabled.unmount();
  const loading = await render(<Button loading onPress={onPress}>Loading</Button>);
  expect(loading.getByRole('button').props.accessibilityState.busy).toBe(true);
  await fireEvent.press(loading.getByRole('button'));
  expect(onPress).not.toHaveBeenCalled();
});

it('shows field label and error and toggles password visibility', async () => {
  const screen = await render(<Field label="Password" error="Required" secureTextEntry />);
  expect(screen.getByText('Password')).toBeTruthy();
  expect(screen.getByText('Required')).toBeTruthy();
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
  await fireEvent.press(screen.getByRole('button'));
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
});

it('shows and dismisses a toast', () => {
  jest.useFakeTimers();
  useToastStore.setState({ items: [] });
  useToastStore.getState().show('Saved');
  expect(useToastStore.getState().items.map((item) => item.message)).toEqual(['Saved']);
  jest.runAllTimers();
  expect(useToastStore.getState().items).toEqual([]);
  jest.useRealTimers();
});

it('merges expanded accessibility state with the button disabled and busy states', async () => {
  const screen = await render(<Button loading accessibilityState={{ expanded: true }}>Expand</Button>);
  expect(screen.getByRole('button').props.accessibilityState).toEqual({ expanded: true, disabled: true, busy: true });
});


it('makes the entire checkbox row one target and visibly dims disabled labels and borders', async () => {
  const onChange = jest.fn();
  const screen = await render(<Checkbox label="Store A" checked={false} onChange={onChange} />);
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  expect(screen.getByText('Store A').props.accessible).toBe(false);
  expect(screen.getByText('Store A').props.onPress).toBeUndefined();
  await fireEvent.press(screen.getByText('Store A'));
  expect(onChange).toHaveBeenCalledWith(true);
  await screen.rerender(<Checkbox label="Store A" disabled checked={false} onChange={onChange} />);
  expect(screen.getByRole('checkbox').props.accessibilityState).toEqual({ checked: false, disabled: true });
  expect(screen.getByText('Store A').props.style.color).toBe('#7d746a');
  await fireEvent.press(screen.getByText('Store A'));
  expect(onChange).toHaveBeenCalledTimes(1);
});
