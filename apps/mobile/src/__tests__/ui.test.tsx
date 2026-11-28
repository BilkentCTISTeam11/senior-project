import '../i18n';
import { fireEvent, render } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button, Checkbox, Field, ListRow, Screen, useToastStore } from '../ui';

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

// OC-12 §22.3 W1.4: a disabled outlined button keeps its white face, so it is dimmed; filled ones turn grey instead.
it('W1.4 dims a disabled secondary button and marks it disabled; enabled and filled buttons keep full opacity', async () => {
  const opacity = (screen: Awaited<ReturnType<typeof render>>) => StyleSheet.flatten(screen.getByRole('button').props.style).opacity;
  const disabled = await render(<Button variant="secondary" disabled>Modeli döndür</Button>);
  expect(disabled.getByRole('button').props.accessibilityState.disabled).toBe(true);
  expect(opacity(disabled)).toBe(0.5);
  await disabled.unmount();
  const enabled = await render(<Button variant="secondary" onPress={jest.fn()}>Modeli döndür</Button>);
  expect(enabled.getByRole('button').props.accessibilityState.disabled).toBe(false);
  expect(opacity(enabled)).toBe(1);
  await enabled.unmount();
  const primary = await render(<Button disabled>Start</Button>);
  expect(opacity(primary)).toBe(1);
  await primary.unmount();
  // Busy is not unavailable: a loading secondary button (with or without disabled) keeps its spinner at full opacity.
  for (const extra of [{}, { disabled: true }]) {
    const loading = await render(<Button variant="secondary" loading {...extra}>AR</Button>);
    expect(loading.getByRole('button').props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    expect(opacity(loading)).toBe(1);
    await loading.unmount();
  }
  // The other outlined and clear variants dim the same way.
  for (const variant of ['ghost', 'dangerOutline'] as const) {
    const other = await render(<Button variant={variant} disabled>Other</Button>);
    expect(opacity(other)).toBe(0.5);
    await other.unmount();
  }
});

/** The host scroll views (RCTScrollView) of a render, for their props. */
function hostScrollViews(screen: { root: unknown }): Record<string, unknown>[] {
  type Node = { type: string; props: Record<string, unknown>; children: (Node | string)[] };
  const out: Record<string, unknown>[] = [];
  const walk = (node: Node | string) => {
    if (typeof node === 'string') return;
    if (node.type === 'RCTScrollView') out.push(node.props);
    node.children.forEach(walk);
  };
  walk(screen.root as Node);
  return out;
}

// OC-12 §22.3 W1.3: the keyboard inset is opt-in, so a screen with its own KeyboardAvoidingView is not inset twice.
it('W1.3 Screen passes keyboardInsets to its ScrollView as automaticallyAdjustKeyboardInsets, only when asked', async () => {
  const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } };
  const withInsets = await render(<SafeAreaProvider initialMetrics={metrics}><Screen scroll keyboardInsets><Text>Form</Text></Screen></SafeAreaProvider>);
  expect(hostScrollViews(withInsets).map((props) => props.automaticallyAdjustKeyboardInsets)).toEqual([true]);
  await withInsets.unmount();
  const plain = await render(<SafeAreaProvider initialMetrics={metrics}><Screen scroll><Text>Form</Text></Screen></SafeAreaProvider>);
  expect(hostScrollViews(plain)).toHaveLength(1);
  expect(hostScrollViews(plain)[0]).not.toHaveProperty('automaticallyAdjustKeyboardInsets');
  await plain.unmount();
});
