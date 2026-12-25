// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { usePress } from './usePress';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A field that counts when it is left, and a button that uses what counts. */
let done: string[];
let root: Root;
let container: HTMLElement;
function Form({ disabled }: { disabled: boolean }) {
  const [typed, setTyped] = useState('old');
  const [counts, setCounts] = useState('old');
  const press = usePress(() => done.push(counts));
  return (
    <>
      <input value={typed} onChange={(event) => setTyped(event.target.value)} onBlur={() => setCounts(typed)} />
      <select />
      <button type="button" disabled={disabled} {...press}>
        <span>Kaydet</span>
      </button>
    </>
  );
}
const show = (disabled = false) => act(async () => root.render(<Form disabled={disabled} />));
const input = () => container.querySelector('input')!;
const button = () => container.querySelector('button')!;
const type = (text: string) =>
  act(async () => {
    input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
/** Whether the browser may move the focus to the button now, which would leave the field before the press is over. */
const mouseDown = async (on: Element = button()) => {
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  await act(async () => void on.dispatchEvent(event));
  return !event.defaultPrevented;
};

beforeEach(async () => {
  done = [];
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await show();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('pressing the button does not leave the field yet, so nothing moves under the pointer', async () => {
  await type('new');
  expect(await mouseDown()).toBe(false);
  expect(await mouseDown(container.querySelector('span')!)).toBe(false);
  expect(done).toEqual([]);
});

it('without a text field in use the press is the one of any button', async () => {
  expect(await mouseDown()).toBe(true);
  container.querySelector('select')!.focus();
  expect(await mouseDown()).toBe(true);
});

it('the click leaves the field first and acts with what that changed, also when it moved no focus by itself', async () => {
  await type('new');
  await act(async () => button().click());
  expect(done).toEqual(['new']);
  expect(document.activeElement).toBe(button());
  await act(async () => button().click());
  expect(done).toEqual(['new', 'new']);
});

it('a press without a click does nothing: the pointer was let go somewhere else', async () => {
  await type('new');
  await mouseDown();
  await act(async () => {
    for (const kind of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mouseup']) button().dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true }));
  });
  expect(done).toEqual([]);
});

it('a disabled button does nothing, whatever part of the press reaches it', async () => {
  await show(true);
  await type('new');
  await act(async () => {
    for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend', 'click']) button().dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true }));
    button().click();
  });
  expect(done).toEqual([]);
});
