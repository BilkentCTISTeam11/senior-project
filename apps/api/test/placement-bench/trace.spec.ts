import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import type { LayoutInput, LayoutResult } from '@keyif/scene-engine';
import { loadScenes } from './scenes';
import type { AiRequest } from '../../src/ai/ai.types';
import { captureSafe, tracedAi } from '../../src/ai/propose/proposal-trace';
import { createLayoutCaptureObserver } from '../../src/ai/propose/layout-capture-observer';

const fs = vi.hoisted(() => ({ files: new Map<string, string>(), folders: new Set<string>(), modes: [] as number[], time: 0, fail: false }));
vi.mock('node:fs/promises', () => ({
  mkdir: async (path: string, options: { mode: number }) => { if (fs.fail) throw new Error('write failed'); fs.folders.add(path); fs.modes.push(options.mode); },
  writeFile: async (path: string, value: string, options: { mode: number }) => { fs.files.set(path, value); fs.modes.push(options.mode); },
  rename: async (a: string, b: string) => { fs.files.set(b, fs.files.get(a)!); fs.files.delete(a); },
  readdir: async (dir: string) => [...new Set([...fs.files.keys(), ...fs.folders].filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1).split('/')[0]!))],
  stat: async () => ({ mtimeMs: ++fs.time }),
  unlink: async (path: string) => { fs.files.delete(path); },
  rm: async (path: string) => { fs.folders.delete(path); for (const key of fs.files.keys()) if (key.startsWith(path + '/')) fs.files.delete(key); },
}));
beforeEach(() => { fs.files.clear(); fs.folders.clear(); fs.modes.length = 0; fs.time = 0; fs.fail = false; });
afterEach(() => vi.unstubAllEnvs());
describe('AI-28 F0 raw trace', () => {
  it('observes before parsing including failures; a mutating/throwing observer cannot change parsing', async () => {
    const request = { operationId: 'operation', feature: 'relations', parse: (j: unknown) => j } as AiRequest<unknown>;
    const raw = { relations: [{ item: 'a1' }] };
    const ai = { generate: async <T>(r: AiRequest<T>) => ({ data: r.parse(raw), callId: 'id', model: 'fake', durationMs: 0 }) };
    let calls = 0;
    const wrapped = tracedAi(ai, (event) => { calls++; (event.json as typeof raw).relations.length = 0; throw new Error('observer failed'); });
    expect((await wrapped.generate(request)).data).toEqual(raw);
    expect(raw.relations).toHaveLength(1);
    await expect(wrapped.generate({ ...request, parse: () => { throw new Error('invalid shape'); } })).rejects.toThrow('invalid shape');
    expect(calls).toBe(2);
  });
  it('writes private per-proposal files and all stages; removes free prose, images, secrets and operation ids', async () => {
    const observer = createLayoutCaptureObserver('/tmp/ai28-memory-only', { keep: 2 });
    observer.proposal({ operationId: 'private-operation', phase: 'start', mode: 'PLACE_ONLY', permissions: { allowMoveManual: true, pins: ['p1'], fixedIds: ['fixed'], lockedIds: ['fixed'] } });
    for (const [index, feature] of (['brief', 'selection', 'relations', 'layout-repair', 'notes'] as const).entries()) observer.stage({ operationId: 'private-operation', index, feature,
      json: { relations: [{ item: 'a1', against: { wallIndex: 2 } }], summary: 'Private Person', notes: [{ kind: 'LAYOUT', text: 'Private Person' }], photo: 'data:image/jpeg;base64,IMAGE_PAYLOAD', apiKey: 'SECRET_VALUE', unexpected: 'Private Person', content: [{ type: 'image', source: { type: 'base64', data: 'HIDDEN_IMAGE_PAYLOAD' } }] } });
    observer.layout({ operationId: 'private-operation', solveMs: 1, input: { room: loadScenes()[0]!.room, scene: emptyScene('scene'), products: new Map(), fixtures: new Map(), requests: [], relations: { items: [] } }, result: { status: 'COMPLETE' } as LayoutResult });
    observer.proposal({ operationId: 'private-operation', phase: 'finish', finalScene: emptyScene('scene'), unplaced: [{ itemId: 'a1', reason: 'NO_FIT' }], hardCheck: { passed: true } });
    await observer.flush();
    expect([...fs.files.keys()].filter((p) => p.includes('/stage-'))).toHaveLength(5);
    const stored = [...fs.files.values()].join('\n');
    for (const text of ['private-operation', 'Private Person', 'IMAGE_PAYLOAD', 'HIDDEN_IMAGE_PAYLOAD', 'SECRET_VALUE']) expect(stored).not.toContain(text);
    expect([...fs.files.keys()].some((p) => p.endsWith('/layout.json'))).toBe(true);
    expect(stored).toContain('wallIndex'); expect(stored).toContain('NO_FIT'); expect(stored).toContain('lockedIds');
    expect(fs.modes.every((mode) => [0o600, 0o700].includes(mode))).toBe(true);
  });
  it('preserves the old layout-only flat-file contract', async () => {
    const observer = createLayoutCaptureObserver('/tmp/ai28-memory-only');
    const input: LayoutInput = { room: loadScenes()[0]!.room, scene: emptyScene('scene'), products: new Map(), fixtures: new Map(), requests: [], relations: { items: [] } };
    observer.layout({ operationId: 'legacy', input, result: { status: 'COMPLETE' } as LayoutResult, solveMs: 1 });
    await observer.flush();
    expect(fs.files.size).toBe(1);
    expect([...fs.files.keys()][0]).toContain('/layout-');
  });
  it('bounds retention, tolerates write failure and refuses production/git paths', async () => {
    const errors: unknown[] = [], observer = createLayoutCaptureObserver('/tmp/ai28-memory-only', { keep: 2, onError: (error) => errors.push(error) });
    for (let i = 0; i < 3; i++) observer.proposal({ operationId: `operation-${i}`, phase: 'start' });
    await observer.flush(); expect(fs.files.size).toBe(2);
    fs.fail = true; observer.proposal({ operationId: 'failure', phase: 'error', failure: 'SAVE_RULES' });
    await observer.flush(); expect(errors).toHaveLength(1);
    expect(() => createLayoutCaptureObserver(process.cwd())).toThrow(/outside any git checkout/);
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => createLayoutCaptureObserver('/tmp/ai28-memory-only')).toThrow(/production/);
  });
  it('redacts contact URLs and data strings hidden in unexpected fields', () => {
    const safe = captureSafe({ x: 'data:image/png;base64,private', y: 'contact@example.test', z: 'https://private.test', itemId: 'a1' });
    expect(JSON.stringify(safe)).not.toContain('private'); expect((safe as { itemId: string }).itemId).toBe('a1');
  });
});
