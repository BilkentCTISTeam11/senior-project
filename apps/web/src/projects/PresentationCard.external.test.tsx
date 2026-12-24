// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { testI18n } from '../test-i18n';
import { PresentationCard } from './PresentationCard';
import type { ProjectDetail } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const answer = vi.hoisted(() => ({ published: {} as object }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string } = {}) =>
    options.method === 'POST' ? answer.published : path.endsWith('/presentations') ? [] : { id: 'u1', name: 'T', entitlements: {} },
}));
vi.mock('../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
beforeEach(() => { answer.published = { version: 1 }; });

const publish = async () => {
  const project = { id: 'p1', name: 'P', homes: [{ id: 'h', name: 'Ev', designSets: [{ id: 's', name: 'Set' }] }] } as unknown as ProjectDetail;
  const { element } = await mount([{ path: '/', element: <PresentationCard project={project} /> }], '/', 'tr');
  await click(element.querySelector('input[type="checkbox"]')); // without the plan
  await type(byLabel(element, 'Sunum başlığı'), 'İlk');
  await click(buttonByText(element, 'Sunumu yayınla'));
  await flush();
  return element.textContent!;
};

describe('publishing off-platform products (PRO-V1-8)', () => {
  it('tells why a photo is missing: it could not be copied, or its product stayed in another project', async () => {
    expect(await publish()).not.toContain('fotoğrafı eklen');
    answer.published = { version: 1, photosLeftOut: 2 };
    const failed = await publish();
    expect(failed).toContain('2 platform dışı ürünün fotoğrafı eklenemedi');
    expect(failed).not.toContain('başka bir proje');
    answer.published = { version: 1, photosOtherProject: 1 };
    const moved = await publish();
    expect(moved).toContain('1 platform dışı ürünün fotoğrafı eklenmedi: ev artık başka bir projede');
    expect(moved).not.toContain('eklenemedi');
  });
  it('says before a delete what stays in the presentations that are out', async () => {
    for (const [lng, words] of [['tr', ['sunumlar', 'adı', 'fiyatı', 'fotoğrafı']], ['en', ['Presentations', 'name', 'price', 'photo']]] as const) {
      const text = (await testI18n(lng)).t('projects.external.deleteConfirm', { name: 'X' });
      const last = text.split(/(?<=\.) /).at(-1)!;
      for (const word of words) expect(last).toContain(word);
    }
  });
});
