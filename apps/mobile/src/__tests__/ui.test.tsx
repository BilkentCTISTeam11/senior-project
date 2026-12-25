import '../i18n';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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

// OC-12 §22.3 W1.4 (contrast follow-up): every disabled filled or outlined button gets the grey face by colour, never by
// opacity; a disabled ghost stays clear (wave 1 review).
const VARIANTS = ['primary', 'secondary', 'danger', 'dangerOutline'] as const;
/** Test-only WCAG 2.x relative luminance and contrast ratio of two #rrggbb colours. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** The button's face (the Pressable's flattened style) and its label's colour. */
async function face(element: React.ReactElement) {
  const screen = await render(element);
  const style = StyleSheet.flatten(screen.getByRole('button').props.style) as { backgroundColor: string; borderColor: string; borderWidth: number; opacity: number };
  const text = (StyleSheet.flatten(screen.getByText('Modeli döndür').props.style) as { color: string }).color;
  const state = screen.getByRole('button').props.accessibilityState as { disabled: boolean };
  await screen.unmount();
  return { ...style, text, disabled: state.disabled };
}

it('the contrast helper matches known WCAG ratios', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  expect(contrast('#ffffff', '#ffffff')).toBe(1);
});

it.each(VARIANTS)('W1.4 a disabled %s button is grey by colour (text ≥ 4.5:1 on its face, border ≥ 3:1), at full opacity, marked disabled', async (variant) => {
  const disabled = await face(<Button variant={variant} disabled>Modeli döndür</Button>);
  expect(disabled).toMatchObject({ disabled: true, opacity: 1, backgroundColor: '#ece7df', borderColor: '#7d746a', borderWidth: 1, text: '#4f4840' });
  expect(contrast(disabled.text, disabled.backgroundColor)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(disabled.borderColor, disabled.backgroundColor)).toBeGreaterThanOrEqual(3);
});

it('wave 1 review: a disabled ghost button keeps its clear face and no border, with ink-700 text (≥ 4.5:1 on white)', async () => {
  const disabled = await face(<Button variant="ghost" disabled>Modeli döndür</Button>);
  expect(disabled).toMatchObject({ disabled: true, opacity: 1, backgroundColor: 'transparent', borderWidth: 0, text: '#4f4840' });
  expect(contrast(disabled.text, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  const loading = await face(<Button variant="ghost" loading>Modeli döndür</Button>);
  expect(loading).toMatchObject({ backgroundColor: 'transparent', borderWidth: 0 });
});

it.each(['secondary', 'dangerOutline'] as const)('wave 1 review: a loading %s button keeps its own border (grey only when disabled and not loading)', async (variant) => {
  const enabled = await face(<Button variant={variant} onPress={jest.fn()}>Modeli döndür</Button>);
  for (const extra of [{}, { disabled: true }]) {
    const loading = await face(<Button variant={variant} loading {...extra}>Modeli döndür</Button>);
    expect(loading).toMatchObject({ backgroundColor: '#ffffff', borderColor: enabled.borderColor, borderWidth: 1 });
  }
});

it('W1.4 a disabled secondary button looks clearly different from the enabled white one', async () => {
  const enabled = await face(<Button variant="secondary" onPress={jest.fn()}>Modeli döndür</Button>);
  const disabled = await face(<Button variant="secondary" disabled>Modeli döndür</Button>);
  expect(enabled).toMatchObject({ disabled: false, opacity: 1, backgroundColor: '#ffffff', borderColor: '#d9d2c8', text: '#1f1b16' });
  expect(disabled.backgroundColor).not.toBe(enabled.backgroundColor);
  expect(disabled.borderColor).not.toBe(enabled.borderColor);
  expect(disabled.text).not.toBe(enabled.text);
});

it('W1.4 busy is not unavailable: a loading secondary button keeps its white face, readable, at full opacity', async () => {
  for (const extra of [{}, { disabled: true }]) {
    const screen = await render(<Button variant="secondary" loading {...extra}>AR</Button>);
    const button = screen.getByRole('button');
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    const style = StyleSheet.flatten(button.props.style) as { backgroundColor: string; opacity: number };
    expect(style).toMatchObject({ backgroundColor: '#ffffff', opacity: 1 });
    const text = (StyleSheet.flatten(screen.getByText('AR').props.style) as { color: string }).color;
    expect(contrast(text, style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    await screen.unmount();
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

// Follow-up: the keyboard inset stays on the capture form and, since GENEL-18, the sign-in's code step (the number pad has no
// key to close it, and the ways out are below the field). Only these two and Screen itself (the prop) may name `keyboardInsets`;
// any other screen that wants it is a deliberate change to this list.
it('W1.3 only the guided capture form and the code step opt into Screen keyboardInsets', () => {
  const src = resolve(__dirname, '..');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
  const uses = files(src).flatMap((path) => {
    const count = readFileSync(path, 'utf8').match(/\bkeyboardInsets\b/g)?.length ?? 0;
    return count ? [[relative(src, path), count] as const] : [];
  });
  expect(uses.map(([path]) => path).sort()).toEqual(['auth/MfaCodeStep.tsx', 'objectCapture/GuidedCaptureScreen.tsx', 'ui/Screen.tsx']);
  // The form's one use is the Screen prop on its scroll screen.
  const guided = readFileSync(resolve(src, 'objectCapture/GuidedCaptureScreen.tsx'), 'utf8');
  expect(guided.match(/\bkeyboardInsets\b/g)).toHaveLength(1);
  expect(guided).toMatch(/<Screen scroll keyboardInsets>/);
});
