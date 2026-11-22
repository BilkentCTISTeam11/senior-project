// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { testI18n } from '../test-i18n';
import { SkeletonBar, SkeletonLines } from './Skeleton';
import { CHAT_TOOL_NAMES, toolLabel, toolStatusLabel } from './toolLabels';

type Assistant = { tools: Record<string, string>; toolStatus: Record<string, string>; toolFallback: string };
const copy = { en: (en as unknown as { assistant: Assistant }).assistant, tr: (tr as unknown as { assistant: Assistant }).assistant };

describe('chat tool labels', () => {
  it.each(['tr', 'en'] as const)('%s has a label for every chat tool and each status word', (lang) => {
    for (const name of [...CHAT_TOOL_NAMES, 'unknown']) expect(copy[lang].tools[name]?.trim(), name).toBeTruthy();
    for (const state of ['started', 'done', 'error']) expect(copy[lang].toolStatus[state]?.trim(), state).toBeTruthy();
    expect(copy[lang].toolFallback.trim()).toBeTruthy();
  });

  it('renders the real label and a generic friendly one for an unknown tool, never a key', async () => {
    const turkish = await testI18n('tr');
    expect(toolLabel(turkish.t, 'propose_rearrange')).toBe(copy.tr.tools.propose_rearrange);
    for (const name of ['brand_new_tool', 'Bad.Name', '']) {
      expect(toolLabel(turkish.t, name)).toBe('Tasarım işlemi');
    }
    const english = await testI18n('en');
    expect(toolLabel(english.t, 'brand_new_tool')).toBe('Design step');
    expect(toolStatusLabel(english.t, 'error')).toBe('No result');
    expect(toolStatusLabel(turkish.t, 'weird')).toBe(copy.tr.toolStatus.started);
    for (const text of [toolLabel(turkish.t, 'x_y'), toolStatusLabel(turkish.t, 'error')]) expect(text).not.toMatch(/assistant\.|\./);
  });

  it('falls back to the generic label even when the resource bundle lacks the key', async () => {
    const bare = await testI18n('tr');
    bare.removeResourceBundle('tr', 'translation');
    bare.removeResourceBundle('en', 'translation');
    expect(toolLabel(bare.t, 'propose_rearrange')).toBe('Design step');
    expect(bare.t('assistant.tools.propose_rearrange')).toBe('Propose rearrange');
  });
});

describe('skeleton placeholders', () => {
  it('are decorative and carry the shimmer class', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(<><SkeletonLines /><SkeletonBar /></>));
    expect(container.querySelectorAll('.skeleton-shimmer')).toHaveLength(4);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    act(() => root.unmount());
  });
});
