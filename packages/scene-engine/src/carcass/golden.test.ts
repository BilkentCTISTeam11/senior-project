/**
 * CV3-02 §5 golden Part lists: every template of the frozen Renoda line at each size (min, standard sizes, max, per
 * axis) with its default options, and at its default size with each declared value of each option, standalone with bar
 * handles, plus its default in a run and with knob and gola handles. Template revisions are immutable and placed configs
 * pin them, so a change here changes stored kitchens: it must be a reviewed geometry change (a new well-known key or a
 * new revision), never a silent one. Update with `vitest -u` only together with that review. One file per template
 * (`__golden__/<seedKey>.txt`, review 15), so a change shows only for the templates it touches.
 */
import { describe, expect, it } from 'vitest';
import { carcassLayout, type CarcassInput, type Part } from './parts';
import { defaultOptions, loadRenodaLine, sizesOf, valuesOf, type LineTemplate } from './lineData.testkit';

const data = loadRenodaLine();

/** One Part per line: key role slot thicknessAxis L×W×T @x,y,z grain edges [hw]. */
const line = (p: Part) =>
  [
    p.key,
    p.role,
    p.slot,
    p.thicknessAxis,
    p.sizeMm.join('x'),
    `@${p.positionMm.join(',')}`,
    p.grainAlongLength === null ? 'g-' : p.grainAlongLength ? 'gL' : 'gW',
    p.edges ? `e:${(['lengthA', 'lengthB', 'widthA', 'widthB'] as const).filter((e) => p.edges![e]).join('+')}` : 'e-',
    ...(p.kind === 'HARDWARE' ? ['hw'] : []),
    ...(p.visible ? [] : ['hidden']),
  ].join(' ');

function golden(t: LineTemplate): Record<string, string[]> {
  const firstSlotKind = t.payload.slots?.[0]?.kind;
  const defaults = defaultOptions(t.payload);
  const run = (label: string, c: Partial<CarcassInput>) => {
    const layout = carcassLayout({
      moduleType: t.moduleType,
      ...(firstSlotKind ? { firstSlotKind } : {}),
      width: t.width,
      height: t.height,
      depth: t.depth,
      options: defaults,
      line: data.line,
      handle: 'bar',
      inRun: false,
      ...c,
    });
    expect(layout.issues, label).toEqual([]);
    return [label, layout.parts.map(line)] as const;
  };
  const out: (readonly [string, string[]])[] = [];
  for (const width of sizesOf(t.payload.params.width))
    for (const height of sizesOf(t.payload.params.height))
      for (const depth of sizesOf(t.payload.params.depth)) out.push(run(`${width}x${height}x${depth}`, { width, height, depth }));
  for (const [key, declared] of Object.entries(t.payload.options))
    for (const value of valuesOf(declared)) out.push(run(`default ${key}=${String(value)}`, { options: { ...defaults, [key]: value } }));
  out.push(run('default inRun', { inRun: true }), run('default knob', { handle: 'knob' }), run('default gola', { handle: 'gola' }));
  return Object.fromEntries(out);
}

describe('CV3-02a golden Part lists (Renoda standard line v1)', () => {
  it.each(data.templates.map((t) => [t.seedKey, t] as const))('%s', async (key, t) => {
    const text = Object.entries(golden(t))
      .map(([label, lines]) => [`## ${label}`, ...lines].join('\n'))
      .join('\n\n');
    await expect(`${text}\n`).toMatchFileSnapshot(`./__golden__/${key}.txt`);
  });
});
