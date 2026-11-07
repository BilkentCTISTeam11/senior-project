import { act } from 'react';

/** Sets a controlled input's value the way a user typing does (React tracks the native setter). */
export function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

export const click = (el: Element | null | undefined) => {
  if (!el) throw new Error('element not found');
  act(() => (el as HTMLElement).click());
};

/** i18n mock: the key, with the interpolation options appended so a test can assert them. */
export const tMock = (key: string, options?: Record<string, unknown>) => {
  if (!options) return key;
  const { defaultValue: _d, ...rest } = options;
  return Object.keys(rest).length ? `${key}${JSON.stringify(rest)}` : key;
};
