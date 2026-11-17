// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { aiPanelIconDisc } from './AiPanelHero';
import { ctaPrimary, ctaSecondary, ctaText } from './styles';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
/** Read balanced CSS blocks, including the nested rules in a media query or keyframe. */
function block(header: string, source = css): string {
  const start = source.indexOf(`${header} {`);
  expect(start, `CSS block ${header} exists`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', start);
  let depth = 1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return compact(source.slice(open + 1, i));
  }
  throw new Error(`Unclosed CSS block ${header}`);
}

describe('assistant panel motion contract', () => {
  it('uses the launcher origin, a 350ms soft opening and a later 200ms closing rule', () => {
    expect(css).toContain('--ease-spring-soft: cubic-bezier(0.22, 1, 0.36, 1);');
    expect(css).toContain('@supports (animation-timing-function: linear(0, 1))');
    expect(css).toContain('--ease-spring-soft: linear(0, 0.136 8.3%, 0.367 16.7%, 0.573 25%, 0.726 33.3%, 0.83 41.7%, 0.897 50%, 0.938 58.3%, 0.964 66.7%, 0.979 75%, 0.988 83.3%, 0.993 91.7%, 1);');
    expect(block('.ai-dialog')).toBe('transform-origin: var(--ai-origin, 100% 100%);');
    expect(block('.ai-dialog[open]')).toBe('animation: ai-panel-in 350ms var(--ease-spring-soft) both;');
    expect(block(".ai-dialog[data-state='closing']")).toBe('animation: ai-panel-out 200ms cubic-bezier(0.4, 0, 1, 1) both;');
    expect(css.indexOf(".ai-dialog[data-state='closing'] {")).toBeGreaterThan(css.indexOf('.ai-dialog[open] {'));
    expect(block('@keyframes ai-panel-in')).toBe('from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: none; }');
    expect(block('@keyframes ai-panel-out')).toBe('from { opacity: 1; transform: none; } to { opacity: 0; transform: scale(0.96); }');
    expect(block('.ai-dialog::backdrop')).toBe('animation: ai-fade-in 200ms ease-out both;');
    expect(block(".ai-dialog[data-state='closing']::backdrop")).toBe('animation: ai-fade-out 200ms ease-in both;');
  });
  it('reduces the panel and backdrop to 120ms opacity-only fades', () => {
    const reduced = block('@media (prefers-reduced-motion: reduce)');
    expect(reduced).toContain('.ai-dialog[open], .ai-dialog::backdrop { animation: ai-fade-in 120ms ease-out both; transform: none; }');
    expect(reduced).toContain(".ai-dialog[data-state='closing'], .ai-dialog[data-state='closing']::backdrop { animation: ai-fade-out 120ms ease-in both; transform: none; }");
    expect(block('@keyframes ai-fade-in')).toBe('from { opacity: 0; } to { opacity: 1; }');
    expect(block('@keyframes ai-fade-out')).toBe('from { opacity: 1; } to { opacity: 0; }');
  });
  it('preserves the owner bubble and welcome animations, timing and reduced-motion behaviour', () => {
    expect(block('@keyframes chat-send-in')).toBe('0% { opacity: 0; transform: translateY(28px) scale(0.92); transform-origin: 100% 100%; } 60% { opacity: 1; transform: translateY(-3px) scale(1.01); transform-origin: 100% 100%; } 100% { opacity: 1; transform: none; transform-origin: 100% 100%; }');
    expect(block('@keyframes chat-reply-in')).toBe('from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; }');
    expect(block('@keyframes ai-welcome-in')).toBe('from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; }');
    const originalWelcome = `@media (prefers-reduced-motion: no-preference) {
      .ai-welcome-item { animation: ai-welcome-in 480ms cubic-bezier(0.2, 0.7, 0.2, 1) both; }
      .ai-welcome .ai-welcome-item:nth-child(4) { animation-delay: 60ms; }
      .ai-welcome > div .ai-welcome-item:nth-child(1) { animation-delay: 140ms; }
      .ai-welcome > div .ai-welcome-item:nth-child(2) { animation-delay: 200ms; }
      .ai-welcome > div .ai-welcome-item:nth-child(3) { animation-delay: 260ms; }
    }`;
    const originalBubbles = `@media (prefers-reduced-motion: no-preference) {
      .chat-send-in > div { animation: chat-send-in 420ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both; transform-origin: 100% 100%; }
      .chat-reply-in { animation: chat-reply-in 360ms ease-out 120ms both; }
    }`;
    expect(compact(css)).toContain(compact(originalWelcome));
    expect(compact(css)).toContain(compact(originalBubbles));
    // Their animations remain inside no-preference blocks rather than receiving new reduced-motion fades.
    expect(css.match(/animation: chat-send-in /g)).toHaveLength(1);
    expect(css.match(/animation: chat-reply-in /g)).toHaveLength(1);
    expect(css.match(/animation: ai-welcome-in /g)).toHaveLength(1);
  });
});

describe('assistant press feedback contract', () => {
  it.each([ctaPrimary, ctaSecondary])('keeps CTA sizing while adding 100ms scale feedback: %s', (classes) => {
    expect(classes.split(' ')).toContain('h-11');
    expect(classes).toContain('transition-[background-color,color,scale]');
    expect(classes).toContain('duration-100'); expect(classes).toContain('active:scale-[.97]');
    expect(classes).toContain('motion-reduce:active:scale-100'); expect(classes).not.toContain('transition-colors');
  });
  it('uses 90ms glass/launcher presses, preserves launcher collapse transitions and reduces send scale to .97', () => {
    expect(block('.ai-glass-btn')).toContain('transform 90ms ease;');
    expect(block('.ai-launcher:active')).toBe('transform: scale(0.97); transition: transform 90ms ease-out, background-color 200ms ease, box-shadow 200ms ease, opacity 200ms ease, padding 220ms ease;');
    expect(block('.ai-launcher')).toContain('transform 150ms ease');
    expect(block('.ai-send:active:not(:disabled)')).toBe('transform: scale(0.97);');
    expect(compact(css)).toContain('.ai-launcher, .ai-launcher-label { transition: none !important; } .ai-launcher:active { transform: none; }');
  });
});

describe('assistant reduced-transparency contract', () => {
  it('removes filters and decorative transparency from all glass states, including hover and open menus', () => {
    const reduced = block('@media (prefers-reduced-transparency: reduce)');
    expect(reduced).toContain(".ai-launcher, .ai-launcher[data-compact='true'], .ai-composer, .ai-glass-btn, .ai-send:disabled, .ai-glass-disc { -webkit-backdrop-filter: none; backdrop-filter: none; }");
    expect(reduced).toContain('.ai-launcher, .ai-launcher:hover { background-color: var(--color-emerald-600); background-image: none; }');
    expect(reduced).toContain('.ai-composer, .ai-composer:focus-within, .ai-glass-btn, .ai-glass-btn:hover, details[open] > .ai-glass-btn, .ai-send:disabled { background-color: #fff; background-image: none; box-shadow: 0 0 0 1px var(--color-ink-200); }');
    expect(reduced).toContain('.ai-glass-btn--primary, .ai-glass-btn--primary:hover { background-color: var(--color-emerald-600); background-image: none; box-shadow: none; }');
    expect(reduced).toContain('.ai-glass-disc { background-color: #fff; background-image: none; }');
    expect(aiPanelIconDisc.split(' ')).toContain('ai-glass-disc');
    expect(css.indexOf('@media (prefers-reduced-transparency: reduce)')).toBeGreaterThan(css.indexOf('.ai-send:disabled {'));
  });
});

describe('assistant type tokens and card buttons', () => {
  it('defines the chat, caption and label text tokens', () => {
    const theme = block('@theme');
    expect(theme).toContain('--text-chat: 1rem; --text-chat--line-height: 1.5;');
    expect(theme).toContain('--text-caption: 0.8125rem; --text-caption--line-height: 1.35; --text-caption--letter-spacing: 0.01em;');
    expect(theme).toContain('--text-label: 0.75rem; --text-label--line-height: 1rem; --text-label--letter-spacing: 0.04em;');
  });
  it('gives the text button a 44px target with no border, next to the filled primary', () => {
    expect(ctaText.split(' ')).toEqual(expect.arrayContaining(['h-11', 'text-emerald-700', 'hover:bg-emerald-100']));
    expect(ctaText).not.toContain('border');
  });
  it('fades scrolled chat content under the toolbar instead of cutting it', () => {
    expect(block(".ai-chat-surface > [role='log']")).toContain('mask-image: linear-gradient(to bottom, transparent 0, black 24px, black calc(100% - 24px), transparent 100%);');
  });
});
