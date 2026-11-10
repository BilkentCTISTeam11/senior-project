import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The editor must not select text on a long press or a drag (the blue selection layer over the viewport), but its text fields must. */
describe('editor surface: no accidental text selection', () => {
  const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('}', start));
  };

  it('turns selection, the long-press callout and the tap flash off on the whole surface', () => {
    const surface = rule('.editor-surface');
    expect(surface).toContain('user-select: none');
    expect(surface).toContain('-webkit-user-select: none');
    expect(surface).toContain('-webkit-touch-callout: none');
    expect(surface).toContain('-webkit-tap-highlight-color: transparent');
  });

  it('keeps text fields and `data-selectable` text selectable', () => {
    const fields = rule('.editor-surface [data-selectable]');
    expect(fields).toContain('user-select: text');
    expect(css).toContain('.editor-surface input,');
    expect(css).toContain(".editor-surface [contenteditable='true'],");
  });

  it('the editor root carries the class', () => {
    const shell = readFileSync(resolve(__dirname, 'EditorShell.tsx'), 'utf8');
    expect(shell).toMatch(/className="editor-surface [^"]*"\s+data-testid="editor"/);
  });
});
