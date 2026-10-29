import { expect, it, vi } from 'vitest';
import type * as Registry from './taxonomy/registry';

// No draft key is retired yet. Exercise read compatibility with test-only retired data.
vi.mock('./taxonomy/registry', async (importOriginal) => {
  const original = await importOriginal<typeof Registry>();
  const sofa = original.CAPTURE_REGISTRY.find((def) => def.key === 'seating.sofa')!;
  const chain = Array.from({ length: 9 }, (_, index) => ({
    ...sofa, key: `seating.retired_${index + 1}`, deprecated: true as const,
    replacedBy: index === 0 ? 'seating.sofa' : `seating.retired_${index}`, aliases: [],
  }));
  return { CAPTURE_REGISTRY: [...original.CAPTURE_REGISTRY, ...chain,
    { ...sofa, key: 'seating.cycle_a', deprecated: true, replacedBy: 'seating.cycle_b', aliases: [] },
    { ...sofa, key: 'seating.cycle_b', deprecated: true, replacedBy: 'seating.cycle_a', aliases: [] },
    { ...sofa, key: 'seating.missing_replacement', deprecated: true, replacedBy: 'seating.missing', aliases: [] },
    { ...sofa, key: 'seating.no_replacement', deprecated: true, aliases: [] }, {
    ...sofa, key: 'seating.retired_sofa', deprecated: true, replacedBy: 'seating.sofa', aliases: ['retired_couch'],
  }] };
});
import { catalogCategoryForCaptureKey } from './taxonomy/catalog';
import { captureKeyLabel, getCaptureKeyDef, isCaptureKey, resolveCaptureKey, retypeCandidates, searchCaptureKeys } from './taxonomy';

it('resolves deprecated keys and their aliases to a current definition', () => {
  expect(isCaptureKey('seating.retired_sofa')).toBe(true);
  expect(getCaptureKeyDef('seating.retired_sofa')).toBe(getCaptureKeyDef('seating.sofa'));
  expect(getCaptureKeyDef('seating.retired_sofa')?.deprecated).toBeUndefined();
  expect(resolveCaptureKey('seating.retired_sofa')).toBe('seating.sofa');
  expect(resolveCaptureKey('retired_couch')).toBe('seating.sofa');
  expect(resolveCaptureKey('seating.retired_sofa.variant')).toBe('seating.sofa');
  expect(captureKeyLabel('seating.retired_sofa', 'en')).toBe('Sofa');
  expect(retypeCandidates('seating.chair')).not.toContain('seating.retired_sofa');
  expect(searchCaptureKeys('sofa', 'en')).not.toContain('seating.retired_sofa');
});


it('follows up to eight replacements and terminates deeper chains, cycles and missing targets', () => {
  expect(getCaptureKeyDef('seating.retired_8')).toBe(getCaptureKeyDef('seating.sofa'));
  for (const key of ['seating.retired_9', 'seating.cycle_a', 'seating.cycle_b', 'seating.missing_replacement', 'seating.no_replacement']) {
    expect(getCaptureKeyDef(key)).toBeUndefined();
  }
  expect(getCaptureKeyDef(' SEATING.RETIRED_SOFA ')).toBe(getCaptureKeyDef('seating.sofa'));
  expect(resolveCaptureKey(' RETIRED_COUCH.future ')).toBe('seating.sofa');
});

it('maps a deprecated capture key through replacedBy to its current catalogue slug', () => {
  expect(catalogCategoryForCaptureKey('seating.retired_sofa')).toBe('kanepe');
});
