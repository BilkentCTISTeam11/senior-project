import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react-native';
import { ICON_PATH, ICON_VIEW_BOX, WORDMARK_PATH, WORDMARK_VIEW_BOX } from '../ui/brandPaths';
import { BrandMark, ICON_COLOR, RenodaWordmark } from '../ui/BrandMark';

const brandFile = (name: string) => readFileSync(resolve(__dirname, '../../../../assets/brand', name), 'utf8');

it('uses the icon colour of the brand file', () => {
  expect(brandFile('renoda-icon.svg').match(/fill="(#[0-9A-Fa-f]{6})"/)?.[1]?.toLowerCase()).toBe(ICON_COLOR.toLowerCase());
});

it.each([
  ['renoda-icon.svg', ICON_VIEW_BOX, ICON_PATH],
  ['renoda-wordmark.svg', WORDMARK_VIEW_BOX, WORDMARK_PATH],
])('%s: the app draws exactly the brand outline', (name, viewBox, path) => {
  const svg = brandFile(name);
  expect(svg.match(/viewBox="([^"]+)"/)?.[1]).toBe(viewBox);
  expect(svg.match(/ d="([^"]+)"/)?.[1]).toBe(path);
  expect(svg).toContain('fill-rule="evenodd"');
});

it('names the wordmark for screen readers', async () => {
  const { getByRole } = await render(<RenodaWordmark accessibilityRole="header" />);
  expect(getByRole('header', { name: 'Renoda' })).toBeTruthy();
});

it('hides the decorative icon from screen readers', async () => {
  const { toJSON } = await render(<BrandMark />);
  const root = toJSON() as { props: Record<string, unknown> };
  expect(root.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(root.props.accessibilityElementsHidden).toBe(true);
});
