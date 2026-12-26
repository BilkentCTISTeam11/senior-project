// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AuthApi from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import { lengthUnitKey, mmInputEnabled, useLengthUnit } from './lengthUnit';

/** docs/tasks/pro/PRO-V2-14-mm-input.md section 4. */
const me = vi.hoisted(() => ({ asked: 0, value: {} as { data?: { entitlements: { proTools?: boolean } }; isError?: boolean } }));
vi.mock('../auth/auth.api', async (importOriginal) => ({ ...(await importOriginal<typeof AuthApi>()), useMe: () => { me.asked++; return me.value; } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seen: ReturnType<typeof useLengthUnit>[] = [];
let root: Root | undefined;
const see = (at: number, choice: ReturnType<typeof useLengthUnit>) => { seen[at] = choice; };
function Reader({ at }: { at: number }) {
  see(at, useLengthUnit());
  return null;
}
const show = async () => {
  root ??= createRoot(document.createElement('div'));
  await act(async () => root!.render(<><Reader at={0} /><Reader at={1} /></>));
  return seen[0]!;
};
const reload = () => { act(() => root?.unmount()); root = undefined; };
const signIn = (id: string) => useAuthStore.setState({ principal: { id, email: `${id}@test.local`, role: 'USER' } as never });
const pro = { data: { entitlements: { proTools: true } } };
const free = { data: { entitlements: { proTools: false } } };

beforeEach(() => {
  vi.stubEnv('VITE_MM_INPUT', '1');
  localStorage.clear();
  seen = [];
  me.value = pro;
});
afterEach(() => { reload(); vi.unstubAllEnvs(); vi.restoreAllMocks(); useAuthStore.setState({ principal: null }); });

it('the flag: only `1` turns it on', () => {
  expect(mmInputEnabled()).toBe(true);
  for (const flag of ['', '0', 'true', 'on', undefined]) {
    vi.stubEnv('VITE_MM_INPUT', flag);
    expect(mmInputEnabled()).toBe(false);
  }
});

describe('useLengthUnit', () => {
  it('with the flag off nobody is asked for the plan', async () => {
    vi.stubEnv('VITE_MM_INPUT', '');
    signIn('u-off');
    me.asked = 0;
    expect(await show()).toMatchObject({ unit: 'cm', canChoose: false });
    expect(me.asked).toBe(0);
  });

  it('Pro starts in mm and may choose; others and the flag off get cm and no choice', async () => {
    signIn('u-start');
    expect(await show()).toMatchObject({ unit: 'mm', canChoose: true });
    me.value = free;
    expect(await show()).toMatchObject({ unit: 'cm', canChoose: false });
    me.value = pro;
    vi.stubEnv('VITE_MM_INPUT', '');
    reload();
    expect(await show()).toMatchObject({ unit: 'cm', canChoose: false });
  });

  it('a choice reaches every reader at once and is there after a reload, for this account only', async () => {
    signIn('u-one');
    await show();
    await act(async () => seen[0]!.setUnit('cm'));
    expect(seen.map((s) => s.unit)).toEqual(['cm', 'cm']);
    expect(localStorage.getItem(lengthUnitKey('u-one'))).toBe('cm');
    reload();
    expect((await show()).unit).toBe('cm');
    signIn('u-two');
    expect((await show()).unit).toBe('mm');
    signIn('u-one');
    expect((await show()).unit).toBe('cm');
  });

  it('while /me loads the remembered choice counts, otherwise cm; a switch would not be true yet', async () => {
    signIn('u-loading');
    me.value = {};
    expect(await show()).toMatchObject({ unit: 'cm', canChoose: false });
    localStorage.setItem(lengthUnitKey('u-loading'), 'mm');
    expect(await show()).toMatchObject({ unit: 'mm', canChoose: false });
    localStorage.setItem(lengthUnitKey('u-loading'), 'metres');
    expect((await show()).unit).toBe('cm');
  });

  it('when /me fails an earlier answer goes on counting; without one it is cm', async () => {
    signIn('u-failing');
    localStorage.setItem(lengthUnitKey('u-failing'), 'mm');
    me.value = { ...pro, isError: true };
    expect(await show()).toMatchObject({ unit: 'mm', canChoose: true });
    me.value = { isError: true };
    expect(await show()).toMatchObject({ unit: 'cm', canChoose: false });
  });

  it('a downgraded account sees cm again, and mm when it comes back', async () => {
    signIn('u-down');
    localStorage.setItem(lengthUnitKey('u-down'), 'mm');
    me.value = free;
    expect((await show()).unit).toBe('cm');
    me.value = pro;
    expect((await show()).unit).toBe('mm');
  });

  it('with blocked storage the choice holds until the page is loaded again', async () => {
    signIn('u-blocked');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect((await show()).unit).toBe('mm');
    await act(async () => seen[0]!.setUnit('cm'));
    expect(seen.map((s) => s.unit)).toEqual(['cm', 'cm']);
  });
});
