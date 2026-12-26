import { expect, it, vi } from 'vitest';
import { addressAgain, isLoadFailure, retrying } from './importAgain';

const HERE = 'https://app.test', said = (address: string) => new TypeError(`Failed to fetch dynamically imported module: ${address}`);

it('another address for every further try of the same file', () => {
  const first = addressAgain(said(`${HERE}/assets/Dialog-abc.js`), HERE, 1);
  expect(first).toBe(`${HERE}/assets/Dialog-abc.js?try=1`);
  expect(addressAgain(said(first!), HERE, 2)).toBe(`${HERE}/assets/Dialog-abc.js?try=2`);
  expect(addressAgain(new TypeError(`error loading dynamically imported module: ${HERE}/src/Dialog.tsx?t=5`), HERE, 1)).toBe(`${HERE}/src/Dialog.tsx?t=5&try=1`);
});
it('none without an address, for another site, or for something that is not an error', () => {
  for (const error of [new TypeError('Importing a module script failed.'), said('https://other.test/a.js'), said('https://'), 'no error', undefined]) expect(addressAgain(error, HERE, 1)).toBeNull();
});
it('the tries are counted for the file, not for who asks: whoever comes next gets the next address', async () => {
  const load = vi.fn(async (): Promise<string> => { throw said(`${HERE}/a.js`); }), answers: (string | Error)[] = [said(`${HERE}/a.js?try=1`), 'there'], asked: string[] = [];
  const ask = retrying(load, HERE, async (address) => { asked.push(address); const next = answers.shift()!; if (next instanceof Error) throw next; return next; });
  await expect(ask()).rejects.toThrow('a.js');
  await expect(ask()).rejects.toThrow('try=1');
  await expect(ask()).resolves.toBe('there');
  expect(asked).toEqual([`${HERE}/a.js?try=1`, `${HERE}/a.js?try=2`]);
  expect(load).toHaveBeenCalledTimes(1);
});
it('without an address in the error the same import is tried again', async () => {
  const load = vi.fn(async () => 'there').mockRejectedValueOnce(new TypeError('Importing a module script failed.')), again = vi.fn();
  const ask = retrying(load, HERE, again);
  await expect(ask()).rejects.toThrow();
  await expect(ask()).resolves.toBe('there');
  expect(again).not.toHaveBeenCalled();
});
it('knows a file that did not load from a fault in the code', () => {
  for (const text of [`Failed to fetch dynamically imported module: ${HERE}/a.js`, `error loading dynamically imported module: ${HERE}/a.js`, 'Importing a module script failed.']) expect(isLoadFailure(new TypeError(text))).toBe(true);
  for (const error of [new TypeError('x is undefined'), 'no error', undefined]) expect(isLoadFailure(error)).toBe(false);
});
