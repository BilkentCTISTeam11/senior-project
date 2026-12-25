// @vitest-environment jsdom
// GENEL-22: cached answers are stored under keys such as ['me'], which do not say whose they are.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useAuthStore } from './auth.store';
import { dropCacheWithPerson } from './personCache';

const tokenOf = (sub: string, n = 0) =>
  `h.${btoa(JSON.stringify({ sub, email: `${sub}@test.local`, role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 900, n }))}.s`;
const signIn = (sub: string, n?: number) =>
  useAuthStore.getState().setTokens({ accessToken: tokenOf(sub, n) });

let qc: QueryClient;
let stop: () => void;
beforeEach(() => {
  qc = new QueryClient();
  stop = dropCacheWithPerson(qc);
});
afterEach(() => {
  stop();
  useAuthStore.getState().clear();
});
const cached = () => qc.getQueryData(['me']);

it.each([
  ['signs out', () => useAuthStore.getState().clear()],
  ['is signed out in this tab only', () => useAuthStore.getState().follow(null)],
  ['is followed by somebody else', () => signIn('burak')],
])('the person %s: their cached data goes', (_case, change) => {
  signIn('ayse');
  qc.setQueryData(['me'], 'ayse');
  change();
  expect(cached()).toBeUndefined();
});

it('a renewed token of the same person keeps it', () => {
  signIn('ayse');
  qc.setQueryData(['me'], 'ayse');
  signIn('ayse', 1);
  useAuthStore.getState().follow(tokenOf('ayse', 2));
  expect(cached()).toBe('ayse');
});

it('a guest who signs in keeps what was read before', () => {
  qc.setQueryData(['products'], 'public');
  signIn('ayse');
  expect(qc.getQueryData(['products'])).toBe('public');
});
