import { expect, it } from 'vitest';
import { addressAgain } from './importAgain';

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
