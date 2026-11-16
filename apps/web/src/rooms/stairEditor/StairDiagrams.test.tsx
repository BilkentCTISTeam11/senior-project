// @vitest-environment jsdom
/* P3-6h h2.9: the explanatory stair diagrams (railing anatomy, railing kind and well mode pictures) in TR and EN. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import {
  RailingAnatomy, RailingOptionPicture, WellOptionPicture, railingParts,
  type RailingAnatomyType, type RailingOptionKind, type WellOptionMode,
} from './StairDiagrams';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABELS = {
  tr: { inner: 'İç korkuluk (boşluk tarafı)', outer: 'Dış korkuluk (duvar/oda tarafı)', left: 'Sol', right: 'Sağ', wall: 'Duvar tutamağı', handrail: 'Küpeşte', baluster: 'Dikme', newel: 'Başlangıç direği', guard: 'Kat boşluğu korkuluğu', well: 'Göz (iki kol arası boşluk)' },
  en: { inner: 'Inner railing (well side)', outer: 'Outer railing (wall/room side)', left: 'Left', right: 'Right', wall: 'Wall handrail', handrail: 'Handrail (top rail)', baluster: 'Baluster', newel: 'Newel post', guard: 'Stairwell guard', well: 'Well (gap between the two flights)' },
} as const;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; host = undefined; });

async function mount(lng: 'tr' | 'en', node: React.ReactNode) {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({ lng, resources: { tr: { translation: tr }, en: { translation: en } }, interpolation: { escapeValue: false } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
  return host;
}

describe('RailingAnatomy', () => {
  for (const lng of ['tr', 'en'] as const) {
    for (const type of ['U', 'L'] as const) {
      it(`${type} ${lng}: names all eight parts, the label list and the accessible name`, async () => {
        const el = await mount(lng, <RailingAnatomy type={type} />);
        const L = LABELS[lng];
        const parts = ['inner', 'outer', 'wall', 'handrail', 'baluster', 'newel', 'guard', 'well'] as const;
        const items = [...el.querySelectorAll('li')].map((li) => li.textContent ?? '');
        expect(items).toHaveLength(8);
        parts.forEach((p, i) => expect(items[i]).toBe(`${i + 1}${L[p]}`));
        const img = el.querySelector('[role="img"]')!;
        const name = img.getAttribute('aria-label') ?? '';
        for (const p of parts) expect(name).toContain(L[p]);
        expect(name).not.toContain('homes.stairs');
      });
    }
    it(`STRAIGHT ${lng}: left/right instead of inner/outer, and no well`, async () => {
      const el = await mount(lng, <RailingAnatomy type="STRAIGHT" />);
      const L = LABELS[lng];
      const text = [...el.querySelectorAll('li')].map((li) => li.textContent ?? '').join('|');
      expect(text).toContain(L.left); expect(text).toContain(L.right);
      expect(text).not.toContain(L.inner); expect(text).not.toContain(L.outer); expect(text).not.toContain(L.well);
      for (const p of ['wall', 'handrail', 'baluster', 'newel', 'guard'] as const) expect(text).toContain(L[p]);
      expect(el.querySelectorAll('li')).toHaveLength(7);
      expect(el.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain(L.left);
    });
  }

  it('every number in the legend is marked on the drawing', async () => {
    for (const type of ['U', 'L', 'STRAIGHT'] as RailingAnatomyType[]) {
      const el = await mount('en', <RailingAnatomy type={type} />);
      const marked = new Set([...el.querySelectorAll('[data-marker]')].map((m) => Number(m.getAttribute('data-marker'))));
      railingParts(type).forEach((_, i) => expect(marked.has(i + 1), `${type} part ${i + 1}`).toBe(true));
      act(() => root!.unmount()); host!.remove();
    }
  });

  it('draws the captions at a readable size (at least 11)', async () => {
    const el = await mount('en', <RailingAnatomy type="U" />);
    for (const t of el.querySelectorAll('svg text')) expect(Number(t.getAttribute('font-size'))).toBeGreaterThanOrEqual(11);
    expect(el.textContent).toContain('Side view');
  });
});

describe('option pictures', () => {
  const kinds: RailingOptionKind[] = ['NONE', 'BALUSTER', 'GLASS', 'BAR', 'WALL', 'TURNED'];
  const modes: WellOptionMode[] = ['OPEN', 'COLUMN', 'LOW_WALL', 'FULL'];
  it('every railing kind renders a 72 x 56 decorative svg with drawn content', async () => {
    for (const kind of kinds) {
      const el = await mount('en', <RailingOptionPicture kind={kind} />);
      const svg = el.querySelector('svg')!;
      expect(svg.getAttribute('data-railing-option')).toBe(kind);
      expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['72', '56']);
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.querySelectorAll('path,line,polygon,ellipse,circle').length).toBeGreaterThan(1);
      act(() => root!.unmount()); host!.remove();
    }
  });
  it('every well mode renders a decorative svg that differs from the others', async () => {
    const seen = new Set<string>();
    for (const mode of modes) {
      const el = await mount('en', <WellOptionPicture mode={mode} />);
      const svg = el.querySelector('svg')!;
      expect(svg.getAttribute('data-well-option')).toBe(mode);
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      seen.add(svg.innerHTML);
      act(() => root!.unmount()); host!.remove();
    }
    expect(seen.size).toBe(modes.length);
  });
});

describe('i18n keys', () => {
  const keys = ['plan', 'side', 'anatomyAlt', ...Object.keys(LABELS.en).map((k) => `part.${k}`)];
  const get = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], o);
  it('every homes.stairs.diagram key exists in TR and EN, with the same set', () => {
    for (const k of keys) {
      expect(typeof get(tr, `homes.stairs.diagram.${k}`), `tr ${k}`).toBe('string');
      expect(typeof get(en, `homes.stairs.diagram.${k}`), `en ${k}`).toBe('string');
    }
    const flat = (o: Record<string, unknown>, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
    expect(flat(get(tr, 'homes.stairs.diagram') as Record<string, unknown>).sort()).toEqual(flat(get(en, 'homes.stairs.diagram') as Record<string, unknown>).sort());
  });
});
