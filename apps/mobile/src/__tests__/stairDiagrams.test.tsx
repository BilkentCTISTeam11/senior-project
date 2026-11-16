import { cleanup, render } from '@testing-library/react-native';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import {
  RailingAnatomy, RailingOptionPicture, WellOptionPicture, railingParts,
  type RailingOptionKind, type WellOptionMode,
} from '../capture/stairEditor/StairDiagrams';

const LABELS = {
  tr: { inner: 'İç korkuluk (boşluk tarafı)', outer: 'Dış korkuluk (duvar/oda tarafı)', left: 'Sol', right: 'Sağ', wall: 'Duvar tutamağı', handrail: 'Küpeşte', baluster: 'Dikme', newel: 'Başlangıç direği', guard: 'Kat boşluğu korkuluğu', well: 'Göz (iki kol arası boşluk)' },
  en: { inner: 'Inner railing (well side)', outer: 'Outer railing (wall/room side)', left: 'Left', right: 'Right', wall: 'Wall handrail', handrail: 'Handrail (top rail)', baluster: 'Baluster', newel: 'Newel post', guard: 'Stairwell guard', well: 'Well (gap between the two flights)' },
} as const;
const HID = { includeHiddenElements: true } as const;
const flat = (o: Record<string, unknown>, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
const diagram = (o: unknown) => (o as { homes: { stairs: { diagram: Record<string, unknown> } } }).homes.stairs.diagram;

afterEach(async () => { await cleanup(); });

describe('RailingAnatomy', () => {
  for (const lng of ['tr', 'en'] as const) {
    beforeEach(async () => { await i18n.changeLanguage(lng); });
    for (const type of ['U', 'L'] as const) {
      it(`${type} ${lng}: names all eight parts and the accessible name`, async () => {
        await i18n.changeLanguage(lng);
        const screen = await render(<RailingAnatomy type={type} width={320} />);
        const L = LABELS[lng];
        for (const p of ['inner', 'outer', 'wall', 'handrail', 'baluster', 'newel', 'guard', 'well'] as const) {
          expect(screen.getByText(L[p], HID)).toBeTruthy();
          expect(screen.getByTestId(`railing-part-${p}`, HID)).toBeTruthy();
        }
        const root = screen.getByTestId('railing-anatomy');
        expect(root.props.accessibilityRole).toBe('image');
        for (const p of Object.values(L)) if (p !== L.left && p !== L.right) expect(root.props.accessibilityLabel).toContain(p);
      });
    }
    it(`STRAIGHT ${lng}: left/right instead of inner/outer, no well`, async () => {
      await i18n.changeLanguage(lng);
      const screen = await render(<RailingAnatomy type="STRAIGHT" width={320} />);
      const L = LABELS[lng];
      expect(screen.getByText(L.left, HID)).toBeTruthy();
      expect(screen.getByText(L.right, HID)).toBeTruthy();
      for (const p of ['inner', 'outer', 'well'] as const) expect(screen.queryByText(L[p], HID)).toBeNull();
      expect(screen.queryByTestId('railing-part-well', HID)).toBeNull();
      expect(screen.getByTestId('railing-anatomy').props.accessibilityLabel).toContain(L.left);
    });
  }
  it('lists seven parts for STRAIGHT and eight for U and L', () => {
    expect(railingParts('STRAIGHT')).toHaveLength(7);
    expect(railingParts('U')).toHaveLength(8);
    expect(railingParts('L')).toHaveLength(8);
  });
});

describe('option pictures', () => {
  it('every railing kind renders, hidden from accessibility', async () => {
    for (const kind of ['NONE', 'BALUSTER', 'GLASS', 'BAR', 'WALL', 'TURNED'] as RailingOptionKind[]) {
      const screen = await render(<RailingOptionPicture kind={kind} color="#000" />);
      expect(screen.getByTestId(`railing-option-${kind}`, HID).props.accessibilityElementsHidden).toBe(true);
      await cleanup();
    }
  });
  it('every well mode renders, hidden from accessibility', async () => {
    for (const mode of ['OPEN', 'COLUMN', 'LOW_WALL', 'FULL'] as WellOptionMode[]) {
      const screen = await render(<WellOptionPicture mode={mode} color="#000" />);
      expect(screen.getByTestId(`well-option-${mode}`, HID).props.accessibilityElementsHidden).toBe(true);
      await cleanup();
    }
  });
});

describe('i18n keys', () => {
  it('every homes.stairs.diagram key exists in TR and EN with the same set', () => {
    const keys = ['plan', 'side', 'anatomyAlt', ...Object.keys(LABELS.en).map((k) => `part.${k}`)];
    for (const k of keys) {
      const get = (o: unknown) => k.split('.').reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], diagram(o));
      expect(typeof get(tr)).toBe('string');
      expect(typeof get(en)).toBe('string');
    }
    expect(flat(diagram(tr)).sort()).toEqual(flat(diagram(en)).sort());
  });
});
