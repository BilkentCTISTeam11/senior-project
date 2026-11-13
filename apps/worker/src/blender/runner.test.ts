import { execFile } from 'node:child_process';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
import { assertBlenderOutput, runBlenderLocal } from './runner.js';

const png = () => {
  const bytes = Buffer.alloc(40);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  return bytes;
};
const glb = () => {
  const bytes = Buffer.alloc(20);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(20, 8);
  return bytes;
};
const tmpRoot = join(tmpdir(), 'keyif-runner-test');
let workDir = '';
let emit: (dir: string) => Promise<void>;

beforeEach(() => {
  vi.clearAllMocks();
  workDir = '';
  emit = async (dir) => {
    await writeFile(join(dir, 'front.png'), png());
  };
  vi.mocked(execFile).mockImplementation(((_command: string, args: string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    workDir = args[args.indexOf('--') + 1]!;
    void emit(workDir).then(
      () => callback(null, '', ''),
      (error: Error) => callback(error, '', ''),
    );
  }) as never);
});

const run = (over: Partial<Parameters<typeof runBlenderLocal>[0]> = {}) =>
  runBlenderLocal({ tmpRoot, script: 'print(1)', inputs: { 'model.glb': glb() }, outputs: ['front.png'], timeoutMs: 1000, ...over });

describe('OC-01 local Blender runner', () => {
  it('runs a factory-clean background Blender on the script, with inputs in a private directory that is removed', async () => {
    let seen: string[] = [];
    emit = async (dir) => {
      seen = (await readdir(dir)).sort();
      expect(await readFile(join(dir, 'script.py'), 'utf8')).toBe('print(1)');
      await writeFile(join(dir, 'front.png'), png());
    };
    const out = await run({ args: ['views', '128'] });
    expect(out['front.png']).toEqual(png());
    expect(seen).toEqual(['model.glb', 'script.py']);
    expect(execFile).toHaveBeenCalledWith(
      'blender',
      ['--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1', '--python', join(workDir, 'script.py'), '--', workDir, 'views', '128'],
      expect.objectContaining({ timeout: 1000, cwd: workDir }),
      expect.any(Function),
    );
    expect(workDir.startsWith(join(tmpRoot, 'blender-'))).toBe(true);
    await expect(access(workDir)).rejects.toThrow();
  });

  it('refuses file names it does not know before spawning anything', async () => {
    await expect(run({ outputs: ['../secret.png'] })).rejects.toThrow('file names');
    await expect(run({ outputs: ['front.png', 'front.png'] })).rejects.toThrow('file names');
    await expect(run({ outputs: [] })).rejects.toThrow('file names');
    await expect(run({ inputs: { 'model.exe': glb() } })).rejects.toThrow('file names');
    await expect(run({ timeoutMs: 0 })).rejects.toThrow('timeout');
    expect(execFile).not.toHaveBeenCalled();
  });

  it('fails and cleans up on a missing or malformed output, and on a failed process', async () => {
    emit = async () => {};
    await expect(run()).rejects.toThrow();
    await expect(access(workDir)).rejects.toThrow();
    emit = async (dir) => {
      await writeFile(join(dir, 'front.png'), 'garbage, long enough to pass the size check............');
    };
    await expect(run()).rejects.toThrow('Malformed PNG');
    emit = async () => {
      throw new Error('blender exited with 1');
    };
    await expect(run()).rejects.toThrow('blender exited with 1');
    await expect(access(workDir)).rejects.toThrow();
  });

  it('does not start once aborted, and keeps running after a failed call', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(run({ signal: controller.signal })).rejects.toThrow();
    expect(execFile).not.toHaveBeenCalled();
    expect((await run())['front.png']).toEqual(png());
  });

  it('checks the magic bytes of each output type', () => {
    expect(() => assertBlenderOutput('model.glb', glb())).not.toThrow();
    expect(() => assertBlenderOutput('model.glb', Buffer.from('not a glb at all, really'))).toThrow();
    expect(() => assertBlenderOutput('a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).not.toThrow();
    expect(() => assertBlenderOutput('a.jpg', png())).toThrow();
    expect(() => assertBlenderOutput('a.json', Buffer.from('{"ok":true}'))).not.toThrow();
    expect(() => assertBlenderOutput('a.json', Buffer.from('{'))).toThrow();
  });
});

describe('OC-01 local Blender runner environment', () => {
  it('starts Blender without the caller\'s environment', async () => {
    process.env.OC01_SECRET_FOR_TEST = 'do-not-leak';
    try {
      await run();
      const options = vi.mocked(execFile).mock.calls[0]![2] as { env: Record<string, string> };
      expect(Object.keys(options.env).sort()).toEqual(['BLENDER_USER_CONFIG', 'BLENDER_USER_SCRIPTS', 'HOME', 'PATH', 'TMPDIR']);
      // What Blender would load of the user's lies inside the work directory, which starts empty and is removed.
      expect(options.env.BLENDER_USER_SCRIPTS!.startsWith(workDir)).toBe(true);
    } finally {
      delete process.env.OC01_SECRET_FOR_TEST;
    }
  });
});
