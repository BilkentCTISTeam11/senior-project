/**
 * OC-27 §5.0c B (architect review item 6): the helper prelude p1 run as the build job runs it (`photoModelPreludeProgram`, on
 * stdin of `python3 -I -S -B -`, as both sandbox adapters do), with the host's Python 3.9+ (KEYIF_PYTHON, else the first on
 * PATH; skipped with a message without one). The golden calls are the step-2 spike's (`prelude-spike/golden.json`): the same
 * bytes held in the pinned sandbox image (3.12), the production sidecar image's Debian python3 (3.11) and the host (3.14). The
 * sandboxes themselves run the job in `test/sculpt-*.docker-check.ts`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { photoModelPreludeProgram } from '@keyif/jobs/photo-model';

function findPython(): string | undefined {
  const candidates = process.env.KEYIF_PYTHON ? [process.env.KEYIF_PYTHON] : ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3.9', 'python'];
  for (const candidate of candidates) {
    try {
      const out = execFileSync(candidate, ['-I', '-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (out.trim() === 'True') return candidate;
    } catch { /* not on PATH or not runnable */ }
  }
  return undefined;
}
const python = findPython();
if (!python) console.warn('SKIPPED: the helper prelude tests need Python 3.9 or later on PATH (or KEYIF_PYTHON); not found here.');

/** A program as the sandbox runs it: on stdin, isolated, no site, no bytecode. */
function run(code: string): { status: number | null; stdout: string; stderr: string } {
  const out = spawnSync(python!, ['-I', '-S', '-B', '-'], { input: code, encoding: 'utf8', timeout: 60_000 });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}
const withPrelude = (source: string) => run(photoModelPreludeProgram('p1', source));
const sha16 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

/** The spike's 16 golden calls (`prelude-spike/tools/golden.py`), each printed on one line with its newlines escaped. */
const GOLDEN_PROGRAM = String.raw`
calls = [
  ("soft_zero", lambda: soft_block(613.48, 613.48, 12, at=(0, 0, 624))),
  ("soft_seat", lambda: soft_block(560, 520, 150, r=25, crown=30, edges={'front': 70}, at=(0, -20, 380))),
  ("soft_back_front", lambda: soft_block(560, 160, 600, r=30, crown=40, face='front', at=(0, 260, 700))),
  ("soft_bullnose_only", lambda: soft_block(500, 500, 100, edges={'front': 50})),
  ("soft_base_corners", lambda: soft_block(1800, 600, 180, r=40, crown=25, edges={'base': 20, 'corners': 60}, at=(0, 0, 300))),
  ("soft_edges_own_opposite", lambda: soft_block(500, 500, 100, crown=10, edges={'top': 20, 'bottom': 10, 'front': 50})),
  ("bar_lean45_z", lambda: bar([(0, 0, 0), (300, 0, 300)], (40, 40))),
  ("bar_box", lambda: bar([(200, -200, 0), (200, -200, 450)], (40, 40))),
  ("bar_sehpa_loft", lambda: bar([(0, 0, 120), (0, 0, 618)], (188, 188), taper=180/188)),
  ("bar_cyl", lambda: bar([(0, 0, 0), (0, 0, 400)], ('round', 40))),
  ("bar_C", lambda: bar([(250, -250, 0), (250, -290, 220), (250, -265, 440)], (38, 32), taper=0.8)),
  ("bar_splay", lambda: bar([(220, 200, 0), (195, 175, 430)], ('round', 36), taper=(0.7, 0.7))),
  ("bar_super_rail", lambda: bar([(-300, 0, 200), (0, 30, 230), (300, 0, 200)], ('super', 40, 30, 4))),
  ("roll_U", lambda: roll([(-300, -250, 600), (-300, 0, 640), (-200, 220, 690), (0, 300, 720), (200, 220, 690), (300, 0, 640), (300, -250, 600)], ('super', 100, 90, 4))),
  ("roll_line", lambda: roll([(-250, 0, 500), (250, 0, 500)], ('round', 80))),
  ("part_pieces", lambda: '\n'.join(named('back_roll', roll([(-300, 0, 600), (0, 300, 700), (300, 0, 600)], ('round', 90)), 'mat("f")'))),
]
for name, f in calls:
    out = f()
    print(name + '\t' + (out if isinstance(out, str) else '\n'.join(out)).replace('\n', '\\n'))
`;
const GOLDEN: Record<string, string> = {
  bar_C: 'e4cd9f5b7e1e0c14', bar_box: '41a7f3811bc3e431', bar_cyl: '98414c299fece4bd', bar_lean45_z: 'd021d4f84d043426', bar_sehpa_loft: '2a916d7c9e60e92f',
  bar_splay: 'cf25cab1f3c20eac', bar_super_rail: '8edaaf867a2c0db7', part_pieces: '2010a8a4359abdee', roll_U: '9f614f88c24e298a', roll_line: '879fffd924ac104c',
  soft_back_front: '0748cf0ded69c751', soft_base_corners: 'bd3daf85b48d1078', soft_bullnose_only: '255037cdbda50dda', soft_edges_own_opposite: '977c9e5ebd93e40a',
  soft_seat: '7e1eadbaeed74515', soft_zero: '8d113ce535e5b38a',
};

describe.skipIf(!python)(`the helper prelude p1 (${python ?? 'no Python 3.9+'})`, () => {
  it('the 16 golden calls give the spike\'s bytes, twice', () => {
    for (let pass = 0; pass < 2; pass++) {
      const out = withPrelude(GOLDEN_PROGRAM);
      expect(out.status, out.stderr).toBe(0);
      const got = Object.fromEntries(out.stdout.trim().split('\n').map((line) => { const [name, body] = line.split('\t') as [string, string]; return [name, sha16(body)]; }));
      expect(got).toEqual(GOLDEN);
    }
  });

  it('zero radius and crown give exactly today\'s primitive; a straight axis gives today\'s box, loft and cylinder', () => {
    const out = withPrelude([
      'print(soft_block(613.48, 613.48, 12, at=(0, 0, 624)))',
      'print(bar([(200, -200, 0), (200, -200, 450)], (40, 40)))',
      'print(bar([(0, 0, 120), (0, 0, 618)], (188, 188), taper=180/188))',
      "print(bar([(0, 0, 0), (0, 0, 400)], ('round', 40)))",
    ].join('\n'));
    expect(out.stdout).toBe('box(613.48,613.48,12,at=(0,0,624))\nbox(40,40,450,at=(200,-200,225))\n'
      + 'loft([(120,[(-94,-94),(94,-94),(94,94),(-94,94)]),(618,[(-90,-90),(90,-90),(90,90),(-90,90)])])\ncyl(20,400,at=(0,0,200))\n');
  });

  it('a program that uses none of the helpers prints the same with and without the prelude (its own bar, named, math, __main__)', () => {
    const source = [
      'import math',
      'def bar(x0, x1, z, t):  # an agent\'s own helper of the same name',
      '    return "box(%g,%g,%g,at=(%g,0,%g))" % (x1 - x0, 40, t, (x0 + x1) / 2, z)',
      'named = {"top": bar(-300, 300, 600, 20)}',
      'if __name__ == "__main__":',
      '    print(\'units("mm")\')',
      '    for k, v in named.items():',
      '        print("%s = %s | mat(\\"oak\\", color=(0.5,0.4,0.3))" % (k, v))',
      '    print("# %.6f" % math.sin(1.0))',
    ].join('\n');
    const plain = run(source);
    expect(plain.status).toBe(0);
    expect(withPrelude(source)).toEqual(plain);
  });

  it('a traceback names the agent\'s own lines ("program", line N), for a helper\'s refusal and for a syntax error', () => {
    const refused = withPrelude('x = 1\ny = 2\nbar([(0, 0, 0)], (1, 1))\n');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('File "program", line 3, in <module>');
    expect(refused.stderr.trim().split('\n').at(-1)).toBe('ValueError: bar: give 2 to 8 axis points');
    const syntax = withPrelude('x = 1\ny = (\n');
    expect(syntax.status).toBe(1);
    expect(syntax.stderr).toContain('File "program", line 2');
    expect(syntax.stderr).toContain('SyntaxError');
  });

  it('a program that fails after rebinding a helper\'s name gets one more line saying so; any other failure does not', () => {
    const rebound = withPrelude('bar = 40\nfor roll in range(2):\n    pass\nprint(bar([(0, 0, 0), (0, 0, 1)], (1, 1)))\n');
    expect(rebound.status).toBe(1);
    expect(rebound.stderr).toContain('File "program", line 4, in <module>');
    expect(rebound.stderr).toContain("TypeError: 'int' object is not callable");
    expect(rebound.stderr.trim().split('\n').at(-1)).toBe('note: your program rebinds bar, roll, predefined helper names; if you meant a helper, give your own variable another name');
    const other = withPrelude('raise ValueError("mine")\n');
    expect(other.status).toBe(1);
    expect(other.stderr).not.toContain('note:');
    expect(other.stderr.trim().split('\n').at(-1)).toBe('ValueError: mine');
    // A rebound name in a program that does not fail is the program's own business: nothing is added.
    expect(withPrelude('bar = 40\nprint(bar)\n')).toEqual({ status: 0, stdout: '40\n', stderr: '' });
  });

  it('a soft_block whose limits changed what the shape check reads is written with its note line by named(); others are not', () => {
    const out = withPrelude([
      "print('\\n'.join(named('arm', soft_block(100, 690, 240, r=30, crown=12, edges={'front': 50}, at=(-335, -5, 420)), 'mat(\"f\")')))",
      "print('\\n'.join(named('pad', soft_block(400, 400, 20, r=30))))",
      "print('\\n'.join(named('seat', soft_block(560, 569.5, 120, r=20, crown=20, edges={'front': 55}, at=(0, -65.25, 420)))))",
      "print('x = ' + soft_block(400, 400, 20, r=30))",
      "print('\\n'.join(named('board', soft_block(400, 400, 20))))",
    ].join('\n'));
    expect(out.status, out.stderr).toBe(0);
    const lines = out.stdout.trim().split('\n');
    expect(lines.filter((line) => line.startsWith('#'))).toEqual([
      '# p1 soft_block arm crown.top=5/12 edge.front=50/50 edge.back=30/30 edge.sides=30/30 edge.top=40/40',
      '# p1 soft_block pad crown.top=0/0 edge.front=20/30 edge.back=20/30 edge.sides=20/30 edge.top=20/30',
    ]);
    expect(lines.map((line) => line.split(' ')[0])).toEqual(['#', 'arm', '#', 'pad', 'seat', 'x', 'board']);
    expect(lines[1]).toMatch(/^arm = loft\(.* \| move\(-335,-5,420\) \| mat\("f"\)$/);
    expect(lines.at(-1)).toBe('board = box(400,400,20,at=(0,0,0))');
  });
});

/**
 * OC-27 §5.0f: p2 is p1 with refusals that say how to fix the call and a note for a helper's list put where a string goes (paid
 * run 5e548f91: three of seven builds failed in Python on helpers). Every answer p1 gives as text is the same in p2 (the golden
 * calls here; all 16,984 calls of the spike's grids and fuzz were compared offline), including the note line's p1 form.
 */
describe.skipIf(!python)(`the helper prelude p2 (${python ?? 'no Python 3.9+'})`, () => {
  const withP2 = (source: string) => run(photoModelPreludeProgram('p2', source));
  const lastLine = (out: { stderr: string }): string => out.stderr.trim().split('\n').at(-1)!;

  it('the 16 golden calls give the same bytes as p1; notes keep their p1 form', () => {
    const out = withP2(GOLDEN_PROGRAM);
    expect(out.status, out.stderr).toBe(0);
    expect(Object.fromEntries(out.stdout.trim().split('\n').map((line) => { const [name, body] = line.split('\t') as [string, string]; return [name, sha16(body)]; }))).toEqual(GOLDEN);
    const noted = "print('\\n'.join(named('arm', soft_block(100, 690, 240, r=30, crown=12, edges={'front': 50}, at=(-335, -5, 420)), 'mat(\"f\")')))";
    expect(withP2(noted)).toEqual(withPrelude(noted));
  });

  it('each refusal of the paid run says how to fix the call (helper limits: 2-16 roll points, the least bend radius, bar\'s axis that turns back)', () => {
    const points = Array.from({ length: 17 }, (_, k) => `(${k * 40 - 320}, 0, 600)`).join(', ');
    expect(lastLine(withP2(`roll([${points}], ('round', 72, 80))\n`))).toBe('ValueError: roll: give 2 to 16 path points (got 17); thin the path to at most 16 points, or split it into two rolls '
      + 'that share an end point');
    const tight = withP2("roll([(0, 0, 600), (60, 0, 600), (60, 60, 600)], ('round', 72, 80))\n");
    expect(lastLine(tight)).toMatch(/^ValueError: roll: the path bends tighter \(radius \d+ mm\) than the section allows \(53 mm\); spread the points of that bend further apart, or give a smaller section$/);
    expect(lastLine(withP2('bar([(0, 0, 0), (60, 0, 300), (0, 0, 200)], (40, 40))\n'))).toBe('ValueError: bar: the axis turns back along its main direction (z); every point must go on one way along z: split it '
      + 'into two bars that meet where it turns');
    expect(lastLine(withP2('bar([(0, 0, 0)], (1, 1))\n'))).toBe('ValueError: bar: give 2 to 8 axis points (got 1); keep the points where the axis bends and drop the others');
    expect(lastLine(withP2("named('2x', 'box(1,1,1)')\n"))).toBe('ValueError: named: name must be an identifier: a letter, then letters, digits or _');
    // p1's messages are as they were.
    expect(lastLine(withPrelude(`roll([${points}], ('round', 72, 80))\n`))).toBe('ValueError: roll: give 2 to 16 path points');
  });

  it('a helper\'s list put where a string goes gets the note (the paid run\'s TypeError); other failures and the rebind note are as in p1', () => {
    const listed = withP2("lines = ['units(\"mm\")', named('top', 'box(1,1,1)')]\nprint('\\n'.join(lines))\n");
    expect(listed.status).toBe(1);
    expect(listed.stderr).toContain('TypeError: sequence item 1: expected str instance, list found');
    expect(lastLine(listed)).toBe('note: named() and roll() return a list (forma lines, pieces), not a string: add it to your list of lines with lines += named(...), never '
      + 'put it inside a string or as one item of a list');
    expect(withPrelude("lines = ['units(\"mm\")', named('top', 'box(1,1,1)')]\nprint('\\n'.join(lines))\n").stderr).not.toContain('note:');
    // Only those two shapes: another TypeError that names a list is the program's own and gets no note.
    for (const own of ['x = [1, 2]["a"]\n', 'x = {[1]: 2}\n', 'x = [1]()\n']) expect(withP2(own).stderr, own).not.toContain('note:');
    const joined = withP2("print('units(\"mm\")\\n' + named('top', 'box(1,1,1)'))\n");
    expect(joined.stderr).toContain('can only concatenate str (not "list") to str');
    expect(lastLine(joined)).toMatch(/^note: named\(\) and roll\(\) return a list/);
    const rebound = withP2('bar = 40\nprint(bar([(0, 0, 0), (0, 0, 1)], (1, 1)))\n');
    expect(lastLine(rebound)).toBe('note: your program rebinds bar, predefined helper name; if you meant a helper, give your own variable another name');
    expect(lastLine(withP2('raise ValueError("mine")\n'))).toBe('ValueError: mine');
    const fine = "lines = ['units(\"mm\")']\nlines += named('top', 'box(1,1,1)')\nprint('\\n'.join(lines))\n";
    expect(withP2(fine)).toEqual({ status: 0, stdout: 'units("mm")\ntop = box(1,1,1)\n', stderr: '' });
  });
});
