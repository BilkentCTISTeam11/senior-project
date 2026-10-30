import { spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Shell tests of `infra/catalog-import.sh` for the wave-2 flags and the capability probe (CV2-05v-6c, finding A1). The script runs for
 * real in a throw-away checkout with stub `git` and `docker` commands; the probe's node snippet is the real one, executed against a
 * loopback HTTP server that plays the api's `GET /api/v1/health`.
 */
const script = join(dirname(fileURLToPath(import.meta.url)), '../../../../infra/catalog-import.sh');
const SHA = 'a'.repeat(64);
const ACK = SHA.slice(0, 12);
const CANARY = '22222222-2222-2222-2222-222222222222';
const BOTH = ['family-read@1', 'family-collapse@1'];

let root: string;
let health: Server;
let port: number;
let answer: { status: number; body: string } = { status: 200, body: '{}' };

const dockerStub = `#!/usr/bin/env bash
# stub docker: image / container questions are answered from the environment; \`compose ... exec\` runs the real node snippet
case "$1" in
  image) case "$*" in *"{{.Id}}"*) echo "sha256:image-id" ;; *) echo "\${STUB_REVISION:-abc123def456}" ;; esac; exit 0 ;;
  inspect) case "$*" in *"{{.Image}}"*) echo "\${STUB_SERVING:-sha256:image-id}" ;; *"{{.State.Running}}"*) echo "\${STUB_RUNNING:-true}" ;; esac; exit 0 ;;
  compose)
    shift
    while [[ $# -gt 0 ]]; do
      case "$1" in
        ps) if [[ -n "\${STUB_PS_FAIL:-}" ]]; then exit 1; fi; [[ -z "\${STUB_API_ID-api-1}" ]] || echo "\${STUB_API_ID-api-1}"; exit 0 ;;
        exec) shift; shift; shift; if [[ -n "\${STUB_EXEC_SILENT:-}" ]]; then exit 0; fi; API_PORT="\${STUB_PORT:-1}" exec "$@" ;;
        run) echo "RAN: $*" >> "$STUB_LOG"; exit 0 ;;
      esac
      shift
    done ;;
esac
exit 0
`;
const gitStub = `#!/usr/bin/env bash
case "$*" in
  "status --porcelain --untracked-files=no") [[ -z "\${STUB_DIRTY:-}" ]] || echo " M file" ;;
  "rev-parse --short=12 HEAD") echo abc123def456 ;;
  "rev-parse --verify --quiet origin/main") echo deadbeef ;;
  "merge-base --is-ancestor HEAD origin/main") exit "\${STUB_ANCESTOR:-0}" ;;
esac
exit 0
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'wrapper-'));
  mkdirSync(join(root, 'infra'));
  mkdirSync(join(root, 'bin'));
  copyFileSync(script, join(root, 'infra', 'catalog-import.sh'));
  writeFileSync(
    join(root, 'infra', '.env.production'),
    'DATABASE_URL=postgres://u:p@postgres:5432/keyif\n',
  );
  writeFileSync(join(root, 'bin', 'docker'), dockerStub);
  writeFileSync(join(root, 'bin', 'git'), gitStub);
  chmodSync(join(root, 'bin', 'docker'), 0o755);
  chmodSync(join(root, 'bin', 'git'), 0o755);
  mkdirSync(join(root, 'scratch'));
  health = createServer((request, response) => {
    if (request.url !== '/api/v1/health') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
  });
  await new Promise<void>((resolve) => health.listen(0, '127.0.0.1', resolve));
  port = (health.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => health.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

/** Async on purpose: the loopback health server lives in this process and must keep answering while the script runs. */
function wrapper(args: string[], env: Record<string, string> = {}) {
  const log = join(root, 'run.log');
  rmSync(log, { force: true });
  return new Promise<{ code: number | null; err: string; ran: string }>((resolve) => {
    const child = spawn('bash', [join(root, 'infra', 'catalog-import.sh'), ...args], {
      env: {
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        HOME: root,
        STUB_LOG: log,
        STUB_PORT: String(port),
        ...env,
      },
    });
    let err = '';
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    child.on('close', (code) =>
      resolve({ code, err, ran: existsSync(log) ? readFileSync(log, 'utf8') : '' }),
    );
  });
}
const apply = [
  'apply',
  '--kind',
  'attach',
  '--scratch',
  '',
  '--plan-sha256',
  SHA,
  '--ack',
  ACK,
  '--yes',
];
const attachApply = (extra: string[] = [], env: Record<string, string> = {}) =>
  wrapper(apply.map((a) => (a === '' ? join(root, 'scratch') : a)).concat(extra), env);

describe('apply --kind attach: the capability probe (A1)', () => {
  it('runs the importer only when a RUNNING api on this image reports both capabilities, and passes the flags through', async () => {
    answer = { status: 200, body: JSON.stringify({ status: 'ok', capabilities: BOTH }) };
    const r = await attachApply(['--max-chunks', '1']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('capability probe ok');
    expect(r.ran).toMatch(/importer apply --profile live /);
    expect(r.ran).toContain('--kind attach');
    expect(r.ran).toContain('--max-chunks 1');
    // R3: the canary acknowledgement is passed through, only for apply --kind attach
    const rest = await attachApply(['--after-canary', CANARY]);
    expect(rest.code).toBe(0);
    expect(rest.ran).toContain(`--after-canary ${CANARY}`);
    expect(r.ran).toContain(`--plan-sha256 ${SHA}`);
  });

  it('refuses an api that is down (no container), not running, or on another image', async () => {
    answer = { status: 200, body: JSON.stringify({ capabilities: BOTH }) };
    for (const [env, text] of [
      [{ STUB_API_ID: '' }, /api container RUNNING .*it is down/],
      [{ STUB_RUNNING: 'false' }, /RUNNING; it is not/],
      [{ STUB_SERVING: 'sha256:other' }, /another image \(sha256:other\)/],
      [{ STUB_PS_FAIL: '1' }, /docker compose ps failed/],
    ] as const) {
      const r = await attachApply([], env);
      expect(r.code, JSON.stringify(env)).toBe(1);
      expect(r.err).toMatch(text);
      expect(r.ran).toBe('');
    }
  });

  it('refuses an api without capabilities (an old image), with only one of the two, or with the key of another version', async () => {
    for (const body of [
      { status: 'ok' },
      { status: 'ok', capabilities: [] },
      { status: 'ok', capabilities: ['family-read@1'] },
      { status: 'ok', capabilities: ['family-collapse@1'] },
      { status: 'ok', capabilities: ['family-read@2', 'family-collapse@2'] },
      { status: 'ok', capabilities: 'family-read@1,family-collapse@1' },
    ]) {
      answer = { status: 200, body: JSON.stringify(body) };
      const r = await attachApply();
      expect(r.code, JSON.stringify(body)).toBe(1);
      expect(r.err).toMatch(/does not report family-read@1 family-collapse@1/);
      expect(r.ran).toBe('');
    }
  });

  it('fails closed when the health answer cannot be read (error status, garbage, closed port)', async () => {
    for (const next of [
      { status: 503, body: '{}' },
      { status: 200, body: 'not json' },
    ]) {
      answer = next;
      const r = await attachApply();
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/cannot read GET \/api\/v1\/health/);
      expect(r.ran).toBe('');
    }
    answer = { status: 200, body: JSON.stringify({ capabilities: BOTH }) };
    const closed = await attachApply([], { STUB_PORT: '1' });
    expect(closed.code).toBe(1);
    expect(closed.err).toMatch(/cannot read GET/);
    expect(closed.ran).toBe('');
  });

  it('an exit 0 without a verdict is a failed probe (a stub that prints nothing)', async () => {
    answer = { status: 200, body: JSON.stringify({ capabilities: BOTH }) };
    const r = await attachApply([], { STUB_EXEC_SILENT: '1' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/printed no verdict/);
    expect(r.ran).toBe('');
  });

  it('does not probe other modes: a seed apply and every read-only attach mode keep working with the api down', async () => {
    const down = { STUB_API_ID: '' };
    const seed = await wrapper(
      ['apply', '--scratch', join(root, 'scratch'), '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      down,
    );
    expect(seed.code).toBe(0);
    expect(seed.err).not.toMatch(/capability/);
    for (const mode of ['plan', 'report']) {
      const r = await wrapper([mode, '--kind', 'attach', '--scratch', join(root, 'scratch')], down);
      expect(r.code, mode).toBe(0);
      expect(r.ran).toContain(`importer ${mode} --profile live`);
    }
    // the kill switch must work exactly when the api is down or broken
    const kill = await wrapper(
      [
        'deactivate',
        '--kind',
        'attach',
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
        '--wave',
        'new',
      ],
      down,
    );
    expect(kill.code).toBe(0);
    expect(kill.ran).toContain('--wave new');
  });
});

describe('wave-2 flags', () => {
  const ok = ['--scratch', '__S__'];
  const run = (args: string[]) =>
    wrapper(args.map((a) => (a === '__S__' ? join(root, 'scratch') : a)));
  it.each([
    ['an unknown kind', ['plan', '--kind', 'other', ...ok], /--kind must be seed or attach/],
    [
      '--kind attach with verify',
      ['verify', '--kind', 'attach', ...ok],
      /--kind attach works with/,
    ],
    ['--kind attach with snapshot', ['snapshot', '--kind', 'attach'], /--kind attach works with/],
    [
      '--kind attach with probe',
      ['probe', '--kind', 'attach', '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      /--kind attach works with/,
    ],
    [
      '--kind attach with self-check',
      ['self-check', '--kind', 'attach'],
      /takes no arguments|works with/,
    ],
    [
      '--kind attach with --metadata',
      ['plan', '--kind', 'attach', '--metadata', 'embedded'],
      /no embedded metadata/,
    ],
    [
      '--max-chunks on a plan',
      ['plan', '--kind', 'attach', '--max-chunks', '1', ...ok],
      /--max-chunks belongs to apply --kind attach/,
    ],
    [
      '--max-chunks on a seed apply',
      ['apply', '--max-chunks', '1', ...ok, '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      /--max-chunks belongs/,
    ],
    [
      '--max-chunks 0',
      [
        'apply',
        '--kind',
        'attach',
        '--max-chunks',
        '0',
        ...ok,
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /positive number/,
    ],
    [
      '--max-chunks text',
      [
        'apply',
        '--kind',
        'attach',
        '--max-chunks',
        'x',
        ...ok,
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /positive number/,
    ],
    [
      '--after-canary on a plan',
      ['plan', '--kind', 'attach', '--after-canary', CANARY, ...ok],
      /--after-canary belongs to apply --kind attach/,
    ],
    [
      '--after-canary on a seed apply',
      ['apply', '--after-canary', CANARY, ...ok, '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      /--after-canary belongs/,
    ],
    [
      'a bad --after-canary',
      [
        'apply',
        '--kind',
        'attach',
        '--after-canary',
        'x',
        ...ok,
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /--after-canary must be a batch id/,
    ],
    [
      '--wave on a plan',
      ['plan', '--kind', 'attach', '--wave', 'new', ...ok],
      /--wave belongs to deactivate/,
    ],
    [
      '--wave on a seed kill switch',
      ['deactivate', '--wave', 'new', '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      /--wave belongs/,
    ],
    [
      'an unknown wave',
      [
        'deactivate',
        '--kind',
        'attach',
        '--wave',
        'both',
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /--wave must be seeded or new/,
    ],
    [
      '--wave with --batch',
      [
        'rollback',
        '--kind',
        'attach',
        '--wave',
        'new',
        '--batch',
        '11111111-1111-1111-1111-111111111111',
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /exclude each other/,
    ],
    [
      'a write without --yes',
      ['apply', '--kind', 'attach', ...ok, '--plan-sha256', SHA, '--ack', ACK],
      /needs --yes/,
    ],
  ])('refuses %s', async (_name, args, text) => {
    const r = await run(args as string[]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(text);
    expect(r.ran).toBe('');
  });
  it('passes --kind seed through and still refuses a dirty checkout and a HEAD outside origin/main', async () => {
    const r = await run(['plan', '--kind', 'seed', ...ok]);
    expect(r.code).toBe(0);
    expect(r.ran).toContain('--kind seed');
    expect(
      (
        await wrapper(['plan', '--kind', 'attach', '--scratch', join(root, 'scratch')], {
          STUB_DIRTY: '1',
        })
      ).err,
    ).toMatch(/local changes/);
    answer = { status: 200, body: JSON.stringify({ capabilities: BOTH }) };
    expect((await attachApply([], { STUB_ANCESTOR: '1' })).err).toMatch(
      /not contained in origin\/main/,
    );
  });
  it('still forces the live profile and never accepts --profile or --tool-commit', async () => {
    expect((await wrapper(['plan', '--kind', 'attach', '--profile', 'e2e'])).err).toMatch(
      /--profile is fixed/,
    );
    expect((await wrapper(['plan', '--kind', 'attach', '--tool-commit', 'abc1234'])).err).toMatch(
      /--tool-commit is not accepted/,
    );
  });
});
