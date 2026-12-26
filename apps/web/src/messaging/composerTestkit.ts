import { act } from 'react';
import { flush } from '../buildings/testkit';

/** Test helpers for the message composers (jsdom). */
export async function write(box: HTMLTextAreaElement | null, value: string) {
  if (!box) throw new Error('no message box');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
export const enter = (box: HTMLTextAreaElement) =>
  act(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
export const submit = (root: Element) =>
  act(async () => {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
/** React Query tells its observers on a timer: give a refused request and the read after it time to arrive. */
export const settle = async () => {
  for (let i = 0; i < 6; i++) await flush();
};
