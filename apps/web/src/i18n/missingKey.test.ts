import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import { humanizeMissingKey } from './missingKey';

describe('humanizeMissingKey', () => {
  it('turns the last key segment into plain words', () => {
    expect(humanizeMissingKey('assistant.tools.propose_rearrange')).toBe('Propose rearrange');
    expect(humanizeMissingKey('assistant.toolStatus.noResult')).toBe('No result');
    expect(humanizeMissingKey('translation:a.b-c')).toBe('B c');
  });
  it('prefers an explicit default value and never returns a dotted key', () => {
    expect(humanizeMissingKey('assistant.tools.x', 'Design step')).toBe('Design step');
    expect(humanizeMissingKey('a.b', '')).toBe('');
    expect(humanizeMissingKey('assistant.tools.')).not.toContain('.');
  });
  it('is applied by i18next for missing keys in every locale', async () => {
    const i18n = createInstance();
    await i18n.init({
      lng: 'tr',
      resources: { tr: { translation: {} } },
      parseMissingKeyHandler: humanizeMissingKey,
      interpolation: { escapeValue: false },
    });
    expect(i18n.t('assistant.tools.propose_rearrange')).toBe('Propose rearrange');
    expect(i18n.t('assistant.tools.nope', { defaultValue: 'Tasarım işlemi' })).toBe('Tasarım işlemi');
  });
});
