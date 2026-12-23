// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import i18n from '../i18n';
import { SaveErrorAlert } from './SaveErrorAlert';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const quota = (details?: unknown) => new ApiError({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'Compare plans to continue.', details });
async function show(error: unknown, { at = '/rooms/new/templates', lang = 'tr' } = {}) {
  await i18n.changeLanguage(lang);
  await act(async () => { root.render(<MemoryRouter initialEntries={[at]}><SaveErrorAlert error={error}><p>extra</p></SaveErrorAlert></MemoryRouter>); });
  return host.querySelector('[role="alert"]')!;
}
const hrefs = () => [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));

it('names the full room quota with the current count (the server counts the refused room) and what to do now', async () => {
  const alert = await show(quota({ action: 'room.create', used: 4, limit: 3, scope: 'room' }));
  expect(alert.textContent).toContain('Oda hakkın dolu (3 / 3).');
  expect(alert.textContent).toContain('odanı sil');
  expect(alert.textContent).toContain('extra');
  expect(hrefs()).toEqual(['/rooms', '/plans']);
});

it('names the full design quota', async () => {
  expect((await show(quota({ action: 'design.create', used: 4, limit: 3 }))).textContent).toContain('Tasarım hakkın dolu (3 / 3).');
});

it.each([
  ['perRoom', 'bir odaya en fazla 10 ürün'],
  ['total', 'toplamda en fazla 10 ürün'],
])('tells a %s placement limit apart, with the count the action would lead to', async (scope, text) => {
  const alert = await show(quota({ action: 'design.place', used: 12, limit: 10, scope }));
  expect(alert.textContent).toContain(text);
  expect(alert.textContent).toContain('12');
});

it('leaves the numbers out when the error has none, and claims nothing about an unknown action', async () => {
  expect((await show(quota({ action: 'room.create' }))).textContent).toContain('Oda hakkın dolu. ');
  expect((await show(quota())).textContent).toContain('Planındaki bir sınıra ulaştın.');
});

it('does not link to My Rooms on My Rooms', async () => {
  await show(quota({ action: 'design.create', used: 4, limit: 3 }), { at: '/rooms' });
  expect(hrefs()).toEqual(['/plans']);
});

it('never promises a purchase, in either language', async () => {
  for (const lang of ['tr', 'en'])
    for (const action of ['room.create', 'design.create', 'design.place', 'x'])
      expect((await show(quota({ action, used: 4, limit: 3 }), { lang })).textContent).not.toMatch(/yükselt|satın|upgrade|buy|purchase/i);
});

it('shows any other error as before, without links', async () => {
  const alert = await show(new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  expect(alert.textContent).toContain('Bulunamadı');
  expect(hrefs()).toEqual([]);
});

it('comes into view: the button that failed can be far below it on a phone', async () => {
  const seen: Element[] = [];
  Element.prototype.scrollIntoView = function () { seen.push(this); };
  await show(quota({ action: 'room.create', used: 4, limit: 3 }));
  expect(seen).toHaveLength(1);
  expect(seen[0]!.contains(host.querySelector('[role="alert"]'))).toBe(true);
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

it('carries only the product being placed into My Rooms', async () => {
  await show(quota({ action: 'room.create', used: 4, limit: 3 }), { at: '/rooms/new/configurator?place=p1&compose=c1&ai=1' });
  expect(hrefs()).toEqual(['/rooms?place=p1&compose=c1', '/plans']);
});

it('says that a home design counts as one design', async () => {
  expect((await show(quota({ action: 'design.create', used: 4, limit: 3 }))).textContent).toContain('ev tasarımı tek tasarım sayılır');
});
