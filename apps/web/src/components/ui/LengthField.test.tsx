// @vitest-environment jsdom
import { type LengthUnit } from '@keyif/scene-engine';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { LengthField, type LengthFieldProps } from './LengthField';

/** docs/tasks/pro/PRO-V2-14-mm-input.md sections 5 and 6a. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLElement;
const onCommit = vi.fn<(metres: number) => string | undefined>();
const onDraft = vi.fn();
const onRefused = vi.fn();

const show = (props: Partial<LengthFieldProps> & { key?: string } = {}) =>
  act(async () =>
    root.render(
      <LengthField name="w" label={(unit: LengthUnit) => `Genişlik (${unit})`} value={3.85} unit="mm" min={1} max={30} onCommit={onCommit} onDraft={onDraft} onRefused={onRefused} {...props} />,
    ),
  );
const input = () => container.querySelector('input')!;
const label = () => container.querySelector('label')!.textContent;
const error = () => container.querySelector('p')?.textContent ?? null;
const type = (text: string) =>
  act(async () => {
    if (document.activeElement !== input()) input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (name: string) => act(async () => void input().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
const leave = () => act(async () => input().blur());

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  for (const f of [onCommit, onDraft, onRefused]) f.mockReset();
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

it('shows the stored length in the unit and does not touch the text while typing', async () => {
  await show();
  expect([label(), input().value, input().inputMode]).toEqual(['Genişlik (mm)', '3850', 'numeric']);
  for (const text of ['3', '38', '385', '3857', '3 m', ' 3857']) { await type(text); expect(input().value).toBe(text); }
  expect(onCommit).not.toHaveBeenCalled();
  expect(onDraft.mock.calls.map(([metres, reason]) => [metres, reason])).toEqual([
    [null, 'OUT_OF_RANGE'], [null, 'OUT_OF_RANGE'], [null, 'OUT_OF_RANGE'], [3.857, null], [3, null], [3.857, null],
  ]);
  await show({ unit: 'cm', value: 3.857 });
});

it('commits once on Enter and once on leaving, never twice for one after the other', async () => {
  await show();
  await type('3857');
  await key('Enter');
  await leave();
  expect(onCommit.mock.calls).toEqual([[3.857]]);
  await type('4 m');
  await leave();
  expect(onCommit.mock.calls).toEqual([[3.857], [4]]);
});

it('a field nobody changed gives nothing, also with a stored remainder', async () => {
  await show({ value: 3.8554 });
  expect(input().value).toBe('3855');
  await act(async () => input().focus());
  await key('Enter');
  await leave();
  await type('4000');
  await type('3855'); // back to what it showed
  await leave();
  expect(onCommit).not.toHaveBeenCalled();
});

it('Escape brings the shown text back, also from a refused one', async () => {
  await show();
  await type('4000');
  await key('Escape');
  expect(input().value).toBe('3850');
  await type('3.850');
  await leave();
  expect(error()).toBe('Milimetreyi ayraçsız yaz: 3850.');
  await key('Escape');
  expect([input().value, error()]).toEqual(['3850', null]);
  expect(onCommit).not.toHaveBeenCalled();
});

it('says why a text is refused after leaving and not before, and linked for a screen reader', async () => {
  const cases: [string, LengthUnit, string][] = [
    ['', 'mm', 'Bir uzunluk yaz.'],
    ['abc', 'mm', 'Yalnız sayı yaz, örneğin 3850.'],
    ['1e3', 'cm', 'Yalnız sayı yaz, örneğin 385,5.'],
    ['3.850', 'mm', 'Milimetreyi ayraçsız yaz: 3850.'],
    ['385,55', 'cm', 'En küçük ölçü 1 mm. Daha az basamak yaz.'],
    ['999', 'mm', '1000 ile 30000 mm arasında bir değer yaz.'],
    ['30001', 'mm', '1000 ile 30000 mm arasında bir değer yaz.'],
    ['99999999', 'cm', '100 ile 3000 cm arasında bir değer yaz.'],
  ];
  for (const [text, unit, sentence] of cases) {
    await show({ unit });
    await type(text);
    expect(error()).toBeNull();
    await leave();
    expect([input().value, error()]).toEqual([text, sentence]);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input().getAttribute('aria-describedby')!)!.textContent).toBe(sentence);
    expect(container.querySelector('label')!.htmlFor).toBe(input().id);
    expect(onRefused).toHaveBeenLastCalledWith('w', true);
    await key('Escape');
    expect(onRefused).toHaveBeenLastCalledWith('w', false);
  }
  await i18n.changeLanguage('en');
  await show({ unit: 'cm', value: 3.855 });
  expect(input().value).toBe('385.5');
  expect(onCommit).not.toHaveBeenCalled();
});

it('an error goes as soon as the text is good, and stays while it is another bad one', async () => {
  await show();
  await type('3.8');
  await leave();
  await type('3');
  expect(error()).toBe('1000 ile 30000 mm arasında bir değer yaz.');
  await type('3857');
  expect(error()).toBeNull();
  expect(onRefused).toHaveBeenLastCalledWith('w', false);
});

it('a length the form refuses stays with its sentence; leaving does not ask again, Enter does', async () => {
  onCommit.mockReturnValue('Bu uzunluk 3. duvarı ters çevirir.');
  await show();
  await type('4000');
  await key('Enter');
  expect([input().value, error()]).toEqual(['4000', 'Bu uzunluk 3. duvarı ters çevirir.']);
  await leave();
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(error()).not.toBeNull();
  await key('Enter');
  expect(onCommit).toHaveBeenCalledTimes(2);
  onCommit.mockReturnValue(undefined);
  await key('Enter');
  expect(error()).toBeNull();
});

it('a new unit rewrites the text, but not one that is being edited or refused: text, unit and label stay together', async () => {
  await show();
  await show({ unit: 'cm' });
  expect([label(), input().value, input().inputMode]).toEqual(['Genişlik (cm)', '385', 'decimal']);
  expect(onCommit).not.toHaveBeenCalled();

  await show();
  await type('4123');
  await show({ unit: 'cm' }); // the switch, or a plan that ended
  expect([label(), input().value]).toEqual(['Genişlik (mm)', '4123']);
  await leave();
  expect(onCommit.mock.calls).toEqual([[4.123]]);
  expect(label()).toBe('Genişlik (cm)');

  await show();
  await type('3.850');
  await leave();
  await show({ unit: 'cm' });
  expect([label(), input().value, error()]).toEqual(['Genişlik (mm)', '3.850', 'Milimetreyi ayraçsız yaz: 3850.']);
  await key('Escape');
  expect([label(), input().value]).toEqual(['Genişlik (cm)', '385']);
});

it('a text without a good value stays, with its error, until a good one is typed', async () => {
  for (const [text, unit, shown, sentence] of [
    ['38', 'cm', '38', '100 ile 3000 cm arasında bir değer yaz.'],
    ['38', 'mm', '38 cm', '1000 ile 30000 mm arasında bir değer yaz.'],
    ['385.55', 'mm', '385.55 cm', 'En küçük ölçü 1 mm. Daha az basamak yaz.'],
    ['1e2', 'mm', '1e2 cm', 'Yalnız sayı yaz, örneğin 3850.'],
    ['', 'mm', '', 'Bir uzunluk yaz.'],
  ] as const) {
    await show({ key: `${text}${unit}`, value: null, text, unit });
    expect([input().value, error()]).toEqual([shown, sentence]);
    expect(onRefused).toHaveBeenLastCalledWith('w', true);
    await type('3');
    await key('Escape');
    expect([input().value, error()]).toEqual([shown, sentence]);
  }
  await type('3857');
  await key('Enter');
  expect(onCommit.mock.calls).toEqual([[3.857]]);
  await show({ key: 'mm', value: 3.857, unit: 'mm' });
  expect([input().value, error()]).toEqual(['3857', null]);
});

it('a field that goes takes its refusal along', async () => {
  await show();
  await type('');
  await leave();
  expect(onRefused).toHaveBeenLastCalledWith('w', true);
  await show({ key: 'filled again' });
  expect([input().value, error()]).toEqual(['3850', null]);
  expect(onRefused).toHaveBeenLastCalledWith('w', false);
});

it('a form that shows every keystroke gets its number back on Escape, and the exact one when the old text is typed again', async () => {
  // The form keeps the draft itself, as the columns in the editor do: `value` follows what is typed.
  let value: number | null = 3.8554;
  onDraft.mockImplementation((metres: number | null) => { value = metres; });
  const typed = async (text: string) => { await type(text); await show({ value }); };
  await show({ value });
  await typed('4000');
  expect(value).toBe(4);
  await key('Escape');
  await show({ value });
  expect(value).toBe(3.8554);
  expect(input().value).toBe('3855');
  await typed('3');
  expect(value).toBeNull();
  await key('Escape');
  await show({ value });
  expect([value, input().value, error()]).toEqual([3.8554, '3855', null]);
  await typed('385');
  await typed('3855');
  expect(value).toBe(3.8554);
  await leave();
  expect(onCommit).not.toHaveBeenCalled();
  await typed('4000');
  await key('Enter');
  expect(onCommit.mock.calls).toEqual([[4]]);
});

it('a disabled field cannot be typed into', async () => {
  await show({ disabled: true });
  expect(input().disabled).toBe(true);
});
