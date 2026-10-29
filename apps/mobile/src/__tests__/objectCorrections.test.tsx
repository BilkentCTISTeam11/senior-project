import { useState } from 'react';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, StyleSheet, type KeyboardAvoidingViewProps } from 'react-native';
import { getCaptureKeyDef } from '@keyif/scene-schema';
import { ObjectCorrections } from '../capture/ObjectCorrections';
import { applyObjectCorrection, discardCapture, reviewCapture, useCaptureStore } from '../capture/store';
import { captureTransform, sampleScan, sampleScanV2 } from '../capture/sample';
import i18n from '../i18n';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors } from '../theme';

// Preserve the sheet tree while exposing the configured keyboard behavior at this boundary.
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => {
  const React = jest.requireActual('react');
  const View = jest.requireActual('react-native/Libraries/Components/View/View').default;
  return { __esModule: true, default: (props: KeyboardAvoidingViewProps) => React.createElement(View, props) };
});

function Review({ disabled = false }: { disabled?: boolean }) {
  const { input, meta, objectEdited, typeConfirmed } = useCaptureStore();
  const [selected, onSelect] = useState<number | null>(null);
  return <ObjectCorrections input={input!} meta={meta} edited={objectEdited} typeConfirmed={typeConfirmed} disabled={disabled} selected={selected} onSelect={onSelect} />;
}
beforeEach(async () => {
  await i18n.changeLanguage('en');
  const raw = sampleScanV2();
  raw.objects[0]!.category = 'storage';
  raw.objects[0]!.attributes = { storageType: 'shelf' };
  reviewCapture(raw, true, 'Objects');
});
afterEach(discardCapture);

test.each(['en', 'tr'] as const)('renders labelled rows and all three sections with selected state and locale sizes: %s', async (locale) => {
  await i18n.changeLanguage(locale);
  const screen = await render(<Review />);
  expect(screen.getByTestId('capture-object-0').props.accessibilityRole).toBe('button');
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(locale === 'tr' ? /^Raf ·.* m$/ : /^Shelving unit ·.* m$/);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.getByTestId('capture-object-modal').props.accessibilityViewIsModal).toBeUndefined();
  expect(StyleSheet.flatten(screen.getByTestId('capture-object-modal').props.style).maxHeight).toBe('60%');
  expect(screen.getByRole('header', { name: locale === 'tr' ? 'Raf' : 'Shelving unit' })).toBeTruthy();
  expect(screen.getByRole('header', { name: i18n.t('capture.objects.suggestions') })).toBeTruthy();
  expect(screen.getByRole('header', { name: i18n.t('capture.objects.structures') })).toBeTruthy();
  expect(screen.getByLabelText(i18n.t('capture.objects.search')).props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
  expect(screen.getByTestId('capture-object-current').props.accessibilityState.selected).toBe(true);
  const structures = screen.getAllByTestId(/^capture-object-option-structure-/);
  expect(structures.map((row) => row.props.testID)).toEqual([
    'structure.wall', 'structure.half_wall', 'structure.column', 'structure.bulkhead',
    'structure.beam', 'structure.stairs', 'structure.step', 'utilities.duct_box',
  ].map((key) => `capture-object-option-structure-${key}`));
  expect(screen.queryAllByTestId(/^capture-object-option-search-/)).toHaveLength(0);
  expect(screen.getAllByTestId(/^capture-object-option-suggest-/).some((row) => row.props.testID === 'capture-object-option-suggest-storage')).toBe(true);
});

test('Done and Cancel stay outside the shrinking content scroll in a fixed footer', async () => {
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  const scroll = screen.getByTestId('capture-object-scroll');
  const footer = screen.getByTestId('capture-object-footer');
  expect(StyleSheet.flatten(scroll.props.style).flexShrink).toBe(1);
  expect(within(scroll).queryByTestId('capture-object-done')).toBeNull();
  expect(within(scroll).queryByTestId('capture-object-cancel')).toBeNull();
  expect(within(footer).getByTestId('capture-object-done')).toBeTruthy();
  expect(within(footer).getByTestId('capture-object-cancel')).toBeTruthy();
});

test('current type occurs once, at the top, even when it is a building part or a search match', async () => {
  applyObjectCorrection(0, { category: 'structure.column', visible: true });
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'column');
  expect(screen.getByTestId('capture-object-current').props.accessibilityState.selected).toBe(true);
  for (const section of ['suggest', 'structure', 'search']) {
    expect(screen.queryByTestId(`capture-object-option-${section}-structure.column`)).toBeNull();
  }
  expect(screen.getAllByRole('button', { selected: true })).toHaveLength(1);
});

test.each(['ios', 'android'] as const)('uses the shared scrim and only iOS padding keyboard avoidance: %s', async (os) => {
  const oldOS = Platform.OS;
  Platform.OS = os;
  try {
    const screen = await render(<Review />);
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    const keyboard = screen.getByTestId('capture-object-keyboard');
    expect(keyboard.props.behavior).toBe(os === 'ios' ? 'padding' : undefined);
    expect(StyleSheet.flatten(keyboard.props.style).backgroundColor).toBe(colors.scrim);
  } finally { Platform.OS = oldOS; }
});

test('legacy sofa Done is unchanged, leaves edit flags clear, closes the sheet and does not announce a retype', async () => {
  const state = useCaptureStore.getState();
  const object = { ...state.input!.capturedObjects[0]!, category: 'sofa' };
  delete object.rawCategory;
  useCaptureStore.setState({ input: { ...state.input!, capturedObjects: [object] }, meta: null, objectEdited: [false] });
  const before = useCaptureStore.getState();
  const announcement = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  announcement.mockClear();
  try {
    const screen = await render(<Review />);
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    expect(screen.getByTestId('capture-object-current').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-object-current'));
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    expect(useCaptureStore.getState()).toBe(before);
    expect(before.objectEdited).toEqual([false]);
    expect(object.userCorrected).toBe(false);
    expect(screen.queryByTestId('capture-object-modal')).toBeNull();
    expect(announcement).not.toHaveBeenCalled();
  } finally { announcement.mockRestore(); }
});

test('building-part retype and hide stay in the draft until Done; Cancel discards both', async () => {
  const screen = await render(<Review />);
  const before = useCaptureStore.getState();
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.bulkhead'));
  await fireEvent.press(screen.getByTestId('capture-object-visible'));
  expect(screen.getByTestId('capture-object-option-structure-structure.bulkhead').props.accessibilityState.selected).toBe(true);
  expect(useCaptureStore.getState()).toBe(before);
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  expect(useCaptureStore.getState()).toBe(before);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.bulkhead'));
  await fireEvent.press(screen.getByTestId('capture-object-visible'));
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]).toMatchObject({ category: 'structure.bulkhead', rawCategory: 'storage', visible: false, userCorrected: true });
  expect(screen.queryByTestId('capture-object-modal')).toBeNull();
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(/^Bulkhead ·.*edited · hidden$/);
  expect(useCaptureStore.getState().meta!.objects[0]!.attributes).toEqual({ storageType: 'shelf' });
});

test('search folds Turkish, excludes unknown/opening/surface roles, caps at 20 and shows no empty-query results', async () => {
  await i18n.changeLanguage('tr');
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'kose');
  expect(screen.getByTestId('capture-object-option-search-seating.corner_sofa').props.accessibilityLabel).toBe('Köşe koltuk');
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'a');
  const results = screen.getAllByTestId(/^capture-object-option-search-/);
  expect(results).toHaveLength(20);
  for (const row of screen.getAllByTestId(/^capture-object-option-/)) {
    const key = row.props.testID.replace(/^capture-object-option-(suggest|structure|search)-/, '');
    expect(key).not.toBe('unknown');
    expect(['opening', 'surface']).not.toContain(getCaptureKeyDef(key)!.role);
    expect(StyleSheet.flatten(row.props.style).minHeight).toBeGreaterThanOrEqual(44);
  }
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), '   ');
  expect(screen.queryAllByTestId(/^capture-object-option-search-/)).toHaveLength(0);
});

test('restore uses scanned attributes, compares the draft and commits only on Done', async () => {
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.queryByTestId('capture-object-restore')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.bulkhead'));
  expect(screen.getByTestId('capture-object-restore')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-object-restore'));
  expect(screen.queryByTestId('capture-object-restore')).toBeNull();
  const before = useCaptureStore.getState();
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState()).toBe(before);
  await act(() => applyObjectCorrection(0, { category: 'storage', visible: true }));
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toMatch(/^Storage/);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-restore'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('storage');
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('storage.shelf');
});

test('restore is hidden without rawCategory and restores a v1 scan without attributes, including unknown', async () => {
  const raw = sampleScan();
  raw.objects[0]!.category = 'unrecognized';
  reviewCapture(raw, true, 'Unknown');
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.column'));
  await fireEvent.press(screen.getByTestId('capture-object-restore'));
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('unknown');
  const state = useCaptureStore.getState();
  const object = { ...state.input!.capturedObjects[0]!, rawCategory: undefined };
  await act(() => useCaptureStore.setState({ input: { ...state.input!, capturedObjects: [object] } }));
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.column'));
  expect(screen.queryByTestId('capture-object-restore')).toBeNull();
});

test('Done and options disable during saving while Cancel and native close discard the draft', async () => {
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.beam'));
  await act(() => useCaptureStore.setState({ saving: true }));
  await screen.rerender(<Review disabled />);
  expect(screen.getByTestId('capture-object-done').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('capture-object-visible').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('capture-object-cancel').props.accessibilityState.disabled).toBe(false);
  const before = useCaptureStore.getState();
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState()).toBe(before);
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  expect(screen.queryByTestId('capture-object-modal')).toBeNull();
  await act(() => useCaptureStore.setState({ saving: false }));
  await screen.rerender(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent(screen.getByTestId('capture-object-modal'), 'requestClose');
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('storage.shelf');
  expect(screen.queryByTestId('capture-object-modal')).toBeNull();
});

test.each(['ios', 'web'] as const)('announces a committed type change only on native: %s', async (os) => {
  const oldOS = Platform.OS;
  Platform.OS = os;
  const announcement = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  announcement.mockClear();
  try {
    const screen = await render(<Review />);
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.column'));
    expect(announcement).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    if (os === 'ios') expect(announcement).toHaveBeenCalledWith('Type changed to Column');
    else expect(announcement).not.toHaveBeenCalled();
    announcement.mockClear();
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    await fireEvent.press(screen.getByTestId('capture-object-visible'));
    await fireEvent.press(screen.getByTestId('capture-object-done'));
    expect(announcement).not.toHaveBeenCalled();
  } finally { Platform.OS = oldOS; announcement.mockRestore(); }
});

function reviewSuggestedStep() {
  const raw = sampleScanV2();
  raw.objects[0] = { ...raw.objects[0]!, category: 'stairs', attributes: undefined,
    dimensions: { x: 1, y: 0.3, z: 1 }, transform: captureTransform(2.5, 0.15, 3) };
  reviewCapture(raw, true, 'Step');
}
test.each(['en', 'tr'] as const)('low confidence badge, explanation and Confirm commit visibility without announcement: %s', async (locale) => {
  await i18n.changeLanguage(locale);
  reviewSuggestedStep();
  const before = useCaptureStore.getState();
  const announcement = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  announcement.mockClear();
  try {
    const screen = await render(<Review />);
    expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toContain(i18n.t('capture.objects.check'));
    expect(screen.getByTestId('capture-object-1').props.accessibilityLabel).not.toContain(i18n.t('capture.objects.check'));
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    expect(screen.getByText(i18n.t('capture.objects.suggested'))).toBeTruthy();
    const footer = screen.getByTestId('capture-object-footer');
    expect(within(footer).getByTestId('capture-object-confirm').props.accessibilityLabel).toBe(i18n.t('capture.objects.confirm'));
    await fireEvent.press(screen.getByTestId('capture-object-visible'));
    expect(useCaptureStore.getState()).toBe(before);
    await fireEvent.press(screen.getByTestId('capture-object-confirm'));
    expect(screen.queryByTestId('capture-object-modal')).toBeNull();
    expect(useCaptureStore.getState().input!.capturedObjects[0]).toMatchObject({ category: 'structure.step', visible: false, userCorrected: true });
    expect(useCaptureStore.getState().objectEdited).toEqual([true, false]);
    expect(useCaptureStore.getState().meta).toBe(before.meta);
    expect(useCaptureStore.getState().hints).toBe(before.hints);
    expect(announcement).not.toHaveBeenCalled();
    expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).not.toContain(i18n.t('capture.objects.check'));
    expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toContain(i18n.t('capture.objects.edited'));
    await fireEvent.press(screen.getByTestId('capture-object-0'));
    expect(screen.queryByTestId('capture-object-confirm')).toBeNull();
  } finally { announcement.mockRestore(); }
});

test('Confirm follows unchanged draft key; Restore returns to base stairs and does not reclassify', async () => {
  reviewSuggestedStep();
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.getByTestId('capture-object-confirm')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-object-option-structure-structure.column'));
  expect(screen.queryByTestId('capture-object-confirm')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-object-current'));
  expect(screen.getByTestId('capture-object-confirm')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('capture-object-restore'));
  expect(screen.queryByTestId('capture-object-confirm')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.category).toBe('structure.stairs');
  expect(useCaptureStore.getState().meta!.objects[0]!.classification?.key).toBe('structure.step');
});

test('Done without confirm leaves a low suggestion unreviewed; Cancel discards a hide draft', async () => {
  reviewSuggestedStep();
  const before = useCaptureStore.getState();
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState()).toBe(before);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-visible'));
  await fireEvent.press(screen.getByTestId('capture-object-cancel'));
  expect(useCaptureStore.getState()).toBe(before);
});

test('Confirm disables during saving', async () => {
  reviewSuggestedStep();
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await act(() => useCaptureStore.setState({ saving: true }));
  await screen.rerender(<Review disabled />);
  const before = useCaptureStore.getState();
  expect(screen.getByTestId('capture-object-confirm').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId('capture-object-confirm'));
  expect(useCaptureStore.getState()).toBe(before);
});

test('manual review shows badge, editable localized sizes and anchor-filtered retype; Remove splices every aligned array', async () => {
  const raw = sampleScanV2();
  raw.marks = [{ key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.7, 2], method: 'capturedRoom', reseated: true }];
  reviewCapture(raw, true, 'Manual');
  const screen = await render(<Review />);
  expect(screen.getByTestId('capture-object-0').props.accessibilityLabel).toContain('Added by you');
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.getByTestId('capture-object-width')).toBeTruthy();
  expect(screen.getByTestId('capture-object-depth')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('capture-object-height'), '0.8');
  await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'rug');
  expect(screen.queryByTestId('capture-object-option-search-textiles.rug')).toBeNull();
  await fireEvent.press(screen.getByTestId('capture-object-done'));
  expect(useCaptureStore.getState().input!.capturedObjects[0]).toMatchObject({ height: 0.8, userCorrected: true, source: 'MANUAL', anchor: 'CEILING' });
  expect(useCaptureStore.getState().input!.capturedObjects[0]!.position.y).toBeCloseTo(1.9);
  const original = useCaptureStore.getState();
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-remove'));
  expect(useCaptureStore.getState().input!.capturedObjects).toEqual(original.input!.capturedObjects.slice(1));
  expect(useCaptureStore.getState().meta!.objects).toEqual(original.meta!.objects.slice(1));
  expect(useCaptureStore.getState().objectEdited).toEqual(original.objectEdited.slice(1));
});
test('manual corrections reject incompatible anchors and invalid sizes; retype preserves manual provenance', () => {
  const raw = sampleScanV2();
  raw.marks = [{ key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.7, 2], method: 'capturedRoom', reseated: true }];
  reviewCapture(raw, true, 'Manual');
  expect(applyObjectCorrection(0, { category: 'textiles.rug', visible: true })).toBe(false);
  expect(applyObjectCorrection(0, { category: 'lighting.chandelier', visible: true, height: NaN })).toBe(false);
  expect(applyObjectCorrection(0, { category: 'lighting.pendant', visible: true })).toBe('changed');
  expect(useCaptureStore.getState().input!.capturedObjects[0]).toMatchObject({ category: 'lighting.pendant', source: 'MANUAL', anchor: 'CEILING' });
});

test('removing a selected manual object clears the sheet and keeps the next manual metadata aligned', async () => {
  const raw = sampleScanV2();
  raw.marks = [
    { key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.7, 2], method: 'capturedRoom', reseated: true },
    { key: 'textiles.rug', anchor: 'FLOOR', surface: 'floor', position: [2, 0, 2], method: 'arRaycast', reseated: false },
  ];
  reviewCapture(raw, true, 'Manual');
  const screen = await render(<Review />);
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  await fireEvent.press(screen.getByTestId('capture-object-remove'));
  expect(screen.queryByTestId('capture-object-modal')).toBeNull();
  const { input, meta } = useCaptureStore.getState();
  expect(input!.capturedObjects[0]!.category).toBe('textiles.rug');
  expect(meta!.objects[0]).toMatchObject({ manual: true, method: 'arRaycast', reseated: false });
  expect(meta!.objects[1]!.manual).toBeUndefined();
  expect(input!.capturedObjects[1]!.source).toBe('ROOMPLAN');
  await fireEvent.press(screen.getByTestId('capture-object-0'));
  expect(screen.getByTestId('capture-object-current').props.accessibilityLabel).toBe('Rug');
});
