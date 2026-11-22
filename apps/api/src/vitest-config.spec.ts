import { describe, expect, it } from 'vitest';
import e2e from '../vitest.e2e.config';
import unit from '../vitest.config';
import live from '../vitest.ai-live.config';

/** Minimal glob check for the two shapes the configs use: `dir/**\/*.ext` and `dir/**\/name.ext`. */
function matches(pattern: string, path: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*/g, '[^/]*')}$`);
  return re.test(path);
}
const includes = (config: { test?: { include?: string[] } }) => config.test?.include ?? [];
const LIVE_FILES = ['test/live/ai-propose.live.ts', 'test/live/ai-room-draft.live.ts', 'test/live/guard.ts', 'test/live/sub/deep.live.ts',
  'test/live/chat-eval/eval.live.ts', 'test/live/chat-eval/runner.ts', 'test/live/chat-eval/plan.ts',
  'test/live/eval/eval.live.ts', 'test/live/eval/score.ts', 'test/live/eval/eval-db.ts', 'test/live/eval/opening-probe.live.ts'];

describe('vitest configs keep paid live tests out of the default runs', () => {
  it('neither the unit nor the e2e include pattern can match a path under test/live/', () => {
    for (const config of [unit, e2e]) {
      for (const pattern of includes(config)) {
        for (const file of LIVE_FILES) expect(matches(pattern, file), `${pattern} vs ${file}`).toBe(false);
        // A pattern rooted in test/ that is not narrowed to *.e2e.ts would also match live files.
        if (pattern.startsWith('test/')) expect(pattern.endsWith('.e2e.ts')).toBe(true);
      }
    }
  });
  it('the live config includes only test/live files and nothing from the default suites', () => {
    expect(includes(live)).toEqual(['test/live/**/*.live.ts']);
    expect(live.test?.fileParallelism).toBe(false);
    expect(live.test?.globalSetup).toEqual(['test/live/global-setup.ts']);
    for (const pattern of includes(live)) {
      expect(matches(pattern, 'src/ai/ai.client.spec.ts')).toBe(false);
      expect(matches(pattern, 'test/ai-propose.e2e.ts')).toBe(false);
    }
  });
});
