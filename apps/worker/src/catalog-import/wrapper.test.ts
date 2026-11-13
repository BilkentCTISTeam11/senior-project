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
  realpathSync,
  symlinkSync,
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
if [[ -n "\${COMPOSE_PROJECT_NAME:-}\${DOCKER_HOST:-}\${DOCKER_CONTEXT:-}" ]]; then echo "LEAK: $*" >> "$STUB_LEAK"; fi
case "$1" in
  run) echo "OFFLINE: $*" >> "$STUB_LOG"; exit 0 ;;
  image) case "$*" in *"{{.Id}}"*) echo "sha256:image-id" ;; *) echo "\${STUB_REVISION:-abc123def456}" ;; esac; exit 0 ;;
  inspect) case "$*" in *"{{.Image}}"*) echo "\${STUB_SERVING:-sha256:image-id}" ;; *"{{.State.Running}}"*) echo "\${STUB_RUNNING:-true}" ;; esac; exit 0 ;;
  compose)
    shift
    while [[ $# -gt 0 ]]; do
      case "$1" in
        ps) if [[ -n "\${STUB_PS_FAIL:-}" ]]; then exit 1; fi; [[ -z "\${STUB_API_ID-api-1}" ]] || echo "\${STUB_API_ID-api-1}"; exit 0 ;;
        exec) shift; shift; shift; if [[ -n "\${STUB_EXEC_SILENT:-}" ]]; then exit 0; fi; API_PORT="\${STUB_PORT:-1}" exec "$@" ;;
        run) echo "RAN: $*" >> "$STUB_LOG"; env | grep -E '^(DATABASE_URL|S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY|CATALOG_IMPORT_[A-Z]+|COMPOSE_PROJECT_NAME|DOCKER_HOST|DOCKER_CONTEXT)=' | sort > "$STUB_ENVLOG"; exit 0 ;;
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
  rmSync(join(root, 'env.log'), { force: true });
  rmSync(join(root, 'leak.log'), { force: true });
  return new Promise<{ code: number | null; err: string; ran: string }>((resolve) => {
    const child = spawn('bash', [join(root, 'infra', 'catalog-import.sh'), ...args], {
      env: {
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        HOME: root,
        STUB_LOG: log,
        STUB_ENVLOG: join(root, 'env.log'),
        STUB_LEAK: join(root, 'leak.log'),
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
    [
      'an unknown kind',
      ['plan', '--kind', 'other', ...ok],
      /--kind must be seed, attach, bulk, surface, object or slug-refold/,
    ],
    [
      '--kind attach with verify',
      ['verify', '--kind', 'attach', ...ok],
      /--kind attach works with/,
    ],
    ['--kind attach with snapshot', ['snapshot', '--kind', 'attach'], /--kind attach works with/],
    [
      '--set outside the surface kind (CV2-16b1b)',
      ['plan', '--kind', 'bulk', '--set', 'w1b', ...ok],
      /--set belongs to --kind surface/,
    ],
    [
      'an unknown surface set (CV2-16b1b)',
      ['plan', '--kind', 'surface', '--set', 'w1c'],
      /--set must be w1a or w1b/,
    ],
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
      /--max-chunks belongs to apply --kind attach, bulk, surface or object/,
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
      /--after-canary belongs to apply --kind attach, bulk, surface or object/,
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

describe('--kind bulk (CV2-05f3)', () => {
  const sc = () => join(root, 'scratch');
  const bulk = (mode: string, extra: string[] = []) => wrapper([mode, '--kind', 'bulk', ...extra]);
  const writeArgs = ['--plan-sha256', SHA, '--ack', ACK, '--yes'];

  it('passes the bulk flags through: chunk size, canary, wave and batch', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const plan = await bulk('plan', ['--scratch', sc(), '--chunk-products', '100']);
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(/importer plan --profile live /);
    expect(plan.ran).toContain('--kind bulk');
    expect(plan.ran).toContain('--chunk-products 100');
    const apply1 = await bulk('apply', ['--scratch', sc(), ...writeArgs, '--max-chunks', '1']);
    expect(apply1.code, apply1.err).toBe(0);
    expect(apply1.ran).toContain('--max-chunks 1');
    // the capability probe is a wave-2 rule: a bulk apply needs no api
    expect(apply1.err).not.toMatch(/capability/);
    const rest = await bulk('apply', ['--scratch', sc(), ...writeArgs, '--after-canary', CANARY]);
    expect(rest.ran).toContain(`--after-canary ${CANARY}`);
    const upload = await bulk('upload', [
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
      '--chunk',
      '3',
    ]);
    expect(upload.code, upload.err).toBe(0);
    expect(upload.ran).toContain('--chunk 3');
    const wave = await bulk('deactivate', [...writeArgs, '--wave']);
    expect(wave.code, wave.err).toBe(0);
    expect(wave.ran).toMatch(/--kind bulk --wave --yes|--wave/);
    expect(wave.ran).not.toMatch(/--wave (seeded|new|__all__)/);
    const one = await bulk('rollback', [...writeArgs, '--batch', CANARY]);
    expect(one.ran).toContain(`--batch ${CANARY}`);
  });

  it('apply --kind bulk needs the api RUNNING on this image (no capability probe); other bulk modes and the rehearsal do not', async () => {
    const apply = ['--scratch', sc(), ...writeArgs];
    for (const [env, text] of [
      [{ STUB_API_ID: '' }, /api container RUNNING .*it is down/],
      [{ STUB_RUNNING: 'false' }, /RUNNING; it is not/],
      [{ STUB_SERVING: 'sha256:other' }, /another image \(sha256:other\)/],
      [{ STUB_PS_FAIL: '1' }, /docker compose ps failed/],
    ] as const) {
      const r = await wrapper(['apply', '--kind', 'bulk', ...apply], env);
      expect(r.code, JSON.stringify(env)).toBe(1);
      expect(r.err).toMatch(text);
      expect(r.ran).toBe('');
    }
    const fine = await wrapper(['apply', '--kind', 'bulk', ...apply]);
    expect(fine.code, fine.err).toBe(0);
    expect(fine.err).not.toMatch(/capability probe/);
    // plan, report and the kill switch keep working with the api down
    const down = { STUB_API_ID: '' };
    expect((await wrapper(['plan', '--kind', 'bulk', '--scratch', sc()], down)).code).toBe(0);
    expect(
      (await wrapper(['deactivate', '--kind', 'bulk', ...writeArgs, '--wave'], down)).code,
    ).toBe(0);
  });

  it('verify and stage run offline with out/ the only writable part of the scratch directory', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    for (const mode of ['verify', 'stage']) {
      const r = await bulk(mode, ['--scratch', sc()]);
      expect(r.code, mode).toBe(0);
      expect(r.ran).toMatch(/^OFFLINE: run --rm --network none --read-only /m);
      const real = realpathSync(sc());
      expect(r.ran).toContain(`-v ${real}:/scratch:ro`);
      expect(r.ran).toContain(`-v ${real}/out:/scratch/out:rw`);
      expect(r.ran, r.ran).toMatch(new RegExp(` ${mode} --scratch /scratch .*--kind bulk`));
      expect(r.ran).not.toContain('RAN:');
    }
    rmSync(join(sc(), 'out'), { recursive: true, force: true });
    const missing = await bulk('verify', ['--scratch', sc()]);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/needs a writable .*out/);
    mkdirSync(join(sc(), 'out'));
  });

  it.each([
    [
      'stage with the seed kind',
      ['stage', '--scratch', '__S__'],
      /stage runs on the Mac for the seed kind/,
    ],
    [
      'an unknown bulk mode',
      ['probe', '--kind', 'bulk', '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      /--kind bulk works with/,
    ],
    [
      '--chunk-products 0',
      ['plan', '--kind', 'bulk', '--scratch', '__S__', '--chunk-products', '0'],
      /--chunk-products must be a number from 1 to 500/,
    ],
    [
      '--chunk-products 501',
      ['plan', '--kind', 'bulk', '--scratch', '__S__', '--chunk-products', '501'],
      /--chunk-products must be a number/,
    ],
    [
      '--chunk-products on a seed plan',
      ['plan', '--scratch', '__S__', '--chunk-products', '5'],
      /--chunk-products belongs to/,
    ],
    [
      '--chunk on an apply',
      ['apply', '--kind', 'bulk', '--scratch', '__S__', '--chunk', '1', ...writeArgs],
      /--chunk belongs to upload --kind bulk/,
    ],
    [
      '--wave with a value on bulk',
      ['deactivate', '--kind', 'bulk', '--wave', 'new', ...writeArgs],
      /--wave takes no value with --kind bulk/,
    ],
    [
      'a bulk kill switch without batch or wave',
      ['deactivate', '--kind', 'bulk', ...writeArgs],
      /needs --batch ID or --wave/,
    ],
    [
      '--wave with --batch',
      ['rollback', '--kind', 'bulk', '--wave', '--batch', CANARY, ...writeArgs],
      /exclude each other/,
    ],
    [
      '--metadata',
      ['plan', '--kind', 'bulk', '--metadata', 'embedded', '--scratch', '__S__'],
      /no embedded metadata/,
    ],
    [
      'a bulk write without --yes',
      ['apply', '--kind', 'bulk', '--scratch', '__S__', '--plan-sha256', SHA, '--ack', ACK],
      /needs --yes/,
    ],
  ])('refuses %s', async (_name, args, text) => {
    const r = await wrapper((args as string[]).map((a) => (a === '__S__' ? sc() : a)));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(text);
    expect(r.ran).toBe('');
  });
});

describe('--rehearsal: the restored live copy (CV2-05f3, spec 4.11)', () => {
  const sc = () => join(root, 'scratch');
  const RO_ID = 'ROACCESSKEY123456';
  const RO_SECRET = 'ro-secret-value-abcdefghij';
  const tokenDir = () => join(root, '.config', 'renoda');
  const token = () => join(tokenDir(), 'r2-readonly.env');
  const putToken = (
    mode = 0o600,
    text = `R2_RO_ACCESS_KEY_ID=${RO_ID}\nR2_RO_SECRET_ACCESS_KEY=${RO_SECRET}\n`,
  ) => {
    mkdirSync(tokenDir(), { recursive: true });
    rmSync(token(), { force: true });
    writeFileSync(token(), text, { mode });
    chmodSync(token(), mode);
  };
  const reh = (
    mode: string,
    extra: string[] = [],
    kind = 'bulk',
    env: Record<string, string> = {},
  ) => wrapper([mode, '--kind', kind, '--rehearsal', ...extra], env);
  const writeArgs = ['--plan-sha256', SHA, '--ack', ACK, '--yes'];

  it('runs the live-rehearsal profile on the rehearsal database with the READ-ONLY token, never printing it', async () => {
    putToken();
    const r = await reh('apply', ['--scratch', sc(), ...writeArgs, '--max-chunks', '1']);
    expect(r.code, r.err).toBe(0);
    expect(r.ran).toMatch(/importer apply --profile live-rehearsal /);
    expect(r.ran).toContain('-e CATALOG_IMPORT_REHEARSAL=1');
    expect(r.ran).not.toContain('CATALOG_IMPORT_LIVE');
    expect(r.err).toMatch(/REHEARSAL WRITE \(apply\) on keyif_restore_rehearsal/);
    // the container gets the rehearsal URL (only the database name replaced); the secrets travel by environment, not by argument
    const env = readFileSync(join(root, 'env.log'), 'utf8');
    expect(env).toContain('DATABASE_URL=postgres://u:p@postgres:5432/keyif_restore_rehearsal');
    expect(env).not.toMatch(/CATALOG_IMPORT_LIVE=1/);
    expect(env).toContain(`S3_ACCESS_KEY_ID=${RO_ID}`);
    expect(env).toContain(`S3_SECRET_ACCESS_KEY=${RO_SECRET}`);
    for (const text of [r.ran, r.err]) {
      expect(text).not.toContain(RO_ID);
      expect(text).not.toContain(RO_SECRET);
    }
    // read-only modes and the attach kind work too
    for (const [mode, kind] of [
      ['plan', 'bulk'],
      ['report', 'bulk'],
      ['snapshot', 'bulk'],
      ['plan', 'attach'],
    ] as const) {
      const ok = await reh(mode, mode === 'snapshot' ? [] : ['--scratch', sc()], kind);
      expect(ok.code, `${mode} ${kind}`).toBe(0);
      expect(ok.ran).toContain(`importer ${mode} --profile live-rehearsal`);
    }
    const kill = await reh('deactivate', [...writeArgs, '--wave']);
    expect(kill.code, kill.err).toBe(0);
    expect(kill.ran).toContain('--wave');
  });

  it('refuses a missing token file (no fallback to the read-write token), an unsafe or incomplete one', async () => {
    rmSync(token(), { force: true });
    const missing = await reh('plan', ['--scratch', sc()]);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/r2_readonly_token_missing/);
    expect(missing.ran).toBe('');
    putToken(0o644);
    const loose = await reh('plan', ['--scratch', sc()]);
    expect(loose.err).toMatch(/r2_readonly_token_unsafe/);
    expect(loose.ran).toBe('');
    putToken(0o600, 'R2_RO_ACCESS_KEY_ID=short\n');
    const bad = await reh('plan', ['--scratch', sc()]);
    expect(bad.err).toMatch(/r2_readonly_token_invalid/);
    expect(bad.ran).toBe('');
    putToken(
      0o600,
      `R2_RO_ACCESS_KEY_ID=${RO_ID}\nR2_RO_SECRET_ACCESS_KEY=has a space and $dollar\n`,
    );
    expect((await reh('plan', ['--scratch', sc()])).err).toMatch(/r2_readonly_token_invalid/);
    putToken();
  });

  it('works with the allowlisted modes and kinds only', async () => {
    putToken();
    const cases: [string, string, string[], RegExp][] = [
      [
        'upload',
        'bulk',
        ['--upload-plan-sha256', SHA, '--ack', ACK, '--yes'],
        /--rehearsal works with/,
      ],
      ['probe', 'bulk', [], /--kind bulk works with/],
      ['verify', 'bulk', [], /--rehearsal works with/],
      ['stage', 'bulk', [], /--rehearsal works with/],
      [
        'plan',
        'seed',
        [],
        /--rehearsal works with --kind bulk, attach, surface, object or slug-refold, or --delta openings, only/,
      ],
      [
        'apply',
        'seed',
        ['--plan-sha256', SHA, '--ack', ACK, '--yes'],
        /--rehearsal works with --kind bulk, attach, surface, object or slug-refold, or --delta openings, only/,
      ],
    ];
    for (const [mode, kind, extra, text] of cases) {
      const r = await wrapper([mode, '--kind', kind, '--rehearsal', '--scratch', sc(), ...extra]);
      expect(r.code, `${mode} ${kind}`).toBe(1);
      expect(r.err, `${mode} ${kind}`).toMatch(text);
      expect(r.ran).toBe('');
    }
  });

  it('CV2-17: slug-refold plan, apply and revert run on the restored copy with the live-rehearsal profile, never on keyif', async () => {
    putToken();
    const ROWS = 'b'.repeat(64);
    const RUN = '33333333-3333-3333-3333-333333333333';
    const cases: [string, string[]][] = [
      ['plan', ['--scope', 'importer', '--only', 'ambientcg:tiles071']],
      ['apply', ['--scope', 'vendor', ...writeArgs]],
      [
        'revert',
        ['--run', RUN, '--rows-sha256', ROWS, '--ack', `${RUN}:${ROWS.slice(0, 12)}`, '--yes'],
      ],
    ];
    for (const [mode, extra] of cases) {
      // the api is down: a rehearsal skips the api image check like every other rehearsal kind (it writes only the restored copy)
      const r = await reh(mode, extra, 'slug-refold', { STUB_API_ID: '' });
      expect(r.code, `${mode}: ${r.err}`).toBe(0);
      expect(r.ran).toMatch(
        new RegExp(`importer ${mode} --profile live-rehearsal .*--kind slug-refold`),
      );
      expect(r.ran).toContain('-e CATALOG_IMPORT_REHEARSAL=1');
      expect(r.ran).not.toContain('CATALOG_IMPORT_LIVE');
      const env = readFileSync(join(root, 'env.log'), 'utf8');
      expect(env).toContain('DATABASE_URL=postgres://u:p@postgres:5432/keyif_restore_rehearsal');
      expect(env).not.toMatch(/DATABASE_URL=\S*\/keyif(\?|$)/m);
      if (mode !== 'plan')
        expect(r.err).toMatch(
          new RegExp(`REHEARSAL WRITE \\(${mode}\\) on keyif_restore_rehearsal`),
        );
    }
    // the gates stay: --yes, the digest ack, the revert ack, and no foreign flags
    const refused: [string, string[], RegExp][] = [
      ['apply', ['--scope', 'vendor', '--plan-sha256', SHA, '--ack', ACK], /needs --yes/],
      [
        'revert',
        ['--run', RUN, '--rows-sha256', ROWS, '--ack', ACK, '--yes'],
        /--ack of revert must be/,
      ],
      ['plan', ['--scope', 'vendor', '--wave'], /takes --scope, --only/],
      ['upload', ['--scope', 'vendor'], /works with plan, apply and revert only/],
    ];
    for (const [mode, extra, text] of refused) {
      const r = await reh(mode, extra, 'slug-refold');
      expect(r.code, mode).toBe(1);
      expect(r.err, mode).toMatch(text);
      expect(r.ran).toBe('');
    }
    // revert stays slug-refold only, also under --rehearsal
    const other = await reh('revert', ['--plan-sha256', SHA, '--ack', ACK, '--yes'], 'bulk');
    expect(other.code).toBe(1);
    expect(other.ran).toBe('');
  });

  it('refuses a live URL it cannot derive the rehearsal URL from', async () => {
    putToken();
    const file = join(root, 'infra', '.env.production');
    const original = readFileSync(file, 'utf8');
    try {
      for (const url of [
        'postgres://u:p@postgres:5432/other',
        'postgres://u:p@postgres:5432/keyif?sslmode=disable',
        'postgresql://u:p@postgres:5432/keyif?schema=public&sslmode=disable',
        'postgresql://u:p@postgres:5432/keyif?schema=other',
        'postgresql://u:p@postgres:5432/keyif?options=-csearch_path%3Dx',
        'postgresql://u:p@postgres:5432/keyif?host=elsewhere',
        'postgres://u:p@postgres:5432/keyif_restore_rehearsal',
      ]) {
        writeFileSync(file, `DATABASE_URL=${url}\n`);
        const r = await reh('plan', ['--scratch', sc()]);
        expect(r.code, url).toBe(1);
        expect(r.err, url).toMatch(/rehearsal_url_underivable/);
        expect(r.ran).toBe('');
      }
    } finally {
      writeFileSync(file, original);
    }
  });

  it('derives the rehearsal URL from the documented production URL, carrying `?schema=public` over and nothing else', async () => {
    putToken();
    const file = join(root, 'infra', '.env.production');
    const original = readFileSync(file, 'utf8');
    try {
      for (const [live, expected] of [
        [
          'postgresql://u:p@postgres:5432/keyif?schema=public',
          'postgresql://u:p@postgres:5432/keyif_restore_rehearsal?schema=public',
        ],
        [
          'postgres://u:p@postgres:5432/keyif',
          'postgres://u:p@postgres:5432/keyif_restore_rehearsal',
        ],
      ] as const) {
        writeFileSync(file, `DATABASE_URL=${live}\n`);
        const r = await reh('plan', ['--scratch', sc()]);
        expect(r.code, live + r.err).toBe(0);
        expect(readFileSync(join(root, 'env.log'), 'utf8')).toContain(`DATABASE_URL=${expected}\n`);
      }
    } finally {
      writeFileSync(file, original);
    }
  });

  it('rehearsal writes also need HEAD contained in origin/main (reads do not), keep the banner and skip the api image check', async () => {
    putToken();
    const args = ['--scratch', sc(), ...writeArgs, '--max-chunks', '1'];
    const off = await reh('apply', args, 'bulk', { STUB_ANCESTOR: '1' });
    expect(off.code).toBe(1);
    expect(off.err).toMatch(/HEAD is not contained in origin\/main/);
    expect(off.ran).toBe('');
    for (const [mode, extra] of [
      ['deactivate', ['--wave']],
      ['rollback', ['--wave']],
      ['reactivate', ['--wave']],
    ] as const) {
      const r = await reh(mode, [...writeArgs, ...extra], 'bulk', { STUB_ANCESTOR: '1' });
      expect(r.code, mode).toBe(1);
      expect(r.err, mode).toMatch(/not contained in origin\/main/);
    }
    // read-only rehearsal modes need no main
    expect((await reh('plan', ['--scratch', sc()], 'bulk', { STUB_ANCESTOR: '1' })).code).toBe(0);
    // an api on another image (or down) does not stop a rehearsal write: it touches the restored copy only
    for (const env of [{ STUB_SERVING: 'sha256:other' }, { STUB_API_ID: '' }]) {
      const ok = await reh('apply', args, 'bulk', env);
      expect(ok.code, JSON.stringify(env) + ok.err).toBe(0);
      expect(ok.err).toMatch(/REHEARSAL WRITE \(apply\) on keyif_restore_rehearsal/);
    }
    // a real live write still refuses the other image
    expect(
      (await wrapper(['apply', '--kind', 'bulk', ...args], { STUB_SERVING: 'sha256:other' })).code,
    ).toBe(1);
  });

  it('refuses a read-write token posing as the read-only one, naming neither value', async () => {
    putToken();
    const file = join(root, 'infra', '.env.production');
    const original = readFileSync(file, 'utf8');
    try {
      writeFileSync(
        file,
        `${original}S3_ACCESS_KEY_ID=${RO_ID}\nS3_SECRET_ACCESS_KEY=read-write-secret-value\n`,
      );
      const r = await reh('plan', ['--scratch', sc()]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/r2_readonly_token_is_readwrite/);
      expect(r.err).not.toContain(RO_ID);
      expect(r.err).not.toContain('read-write-secret-value');
      expect(r.ran).toBe('');
      // the env file may quote the value
      for (const quoted of [`"${RO_ID}"`, `'${RO_ID}'`]) {
        writeFileSync(file, `${original}S3_ACCESS_KEY_ID=${quoted}\n`);
        const q = await reh('plan', ['--scratch', sc()]);
        expect(q.code, quoted).toBe(1);
        expect(q.err, quoted).toMatch(/r2_readonly_token_is_readwrite/);
        expect(q.err).not.toContain(RO_ID);
      }
      // a different read-write key is the normal case
      writeFileSync(file, `${original}S3_ACCESS_KEY_ID=DIFFERENTRWKEY12345\n`);
      expect((await reh('plan', ['--scratch', sc()])).code).toBe(0);
    } finally {
      writeFileSync(file, original);
    }
  });

  it('checks the token directory: a real directory of the caller that is not world-writable (0775 is fine)', async () => {
    putToken();
    chmodSync(tokenDir(), 0o775);
    expect((await reh('plan', ['--scratch', sc()])).code).toBe(0);
    chmodSync(tokenDir(), 0o777);
    const open = await reh('plan', ['--scratch', sc()]);
    expect(open.code).toBe(1);
    expect(open.err).toMatch(/r2_readonly_token_unsafe: .* not world-writable/);
    expect(open.ran).toBe('');
    chmodSync(tokenDir(), 0o755);
    // a symlinked directory is refused
    const real = join(root, 'real-renoda');
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, 'r2-readonly.env'), readFileSync(token()), { mode: 0o600 });
    rmSync(tokenDir(), { recursive: true, force: true });
    symlinkSync(real, tokenDir());
    const linked = await reh('plan', ['--scratch', sc()]);
    expect(linked.code).toBe(1);
    expect(linked.err).toMatch(/r2_readonly_token_unsafe: .* real directory/);
    rmSync(tokenDir(), { force: true });
    rmSync(real, { recursive: true, force: true });
    putToken();
  });

  it('clears leftover project and docker selection variables before the first docker call', async () => {
    putToken();
    const leftovers = {
      COMPOSE_PROJECT_NAME: 'other',
      DOCKER_HOST: 'tcp://elsewhere:2375',
      DOCKER_CONTEXT: 'remote',
    };
    mkdirSync(join(sc(), 'out'), { recursive: true });
    // a database mode (image inspect, compose ps and run), an offline run (image inspect, docker run) and the offline self-check
    for (const args of [
      ['plan', '--kind', 'bulk', '--scratch', sc()],
      ['verify', '--kind', 'bulk', '--scratch', sc()],
      ['self-check'],
    ]) {
      const r = await wrapper(args, leftovers);
      expect(r.code, `${args.join(' ')}: ${r.err}`).toBe(0);
      expect(existsSync(join(root, 'leak.log')), `${args.join(' ')} leaked into docker`).toBe(
        false,
      );
      if (args[0] === 'plan') {
        expect(readFileSync(join(root, 'env.log'), 'utf8')).not.toMatch(
          /COMPOSE_PROJECT_NAME|DOCKER_HOST|DOCKER_CONTEXT/,
        );
      }
    }
  });

  it('a normal live run keeps the read-write settings of .env.production and never sees the rehearsal switch', async () => {
    putToken();
    const r = await wrapper(['plan', '--kind', 'bulk', '--scratch', sc()], {
      CATALOG_IMPORT_REHEARSAL: '1',
      S3_ACCESS_KEY_ID: 'inherited',
    });
    expect(r.code, r.err).toBe(0);
    expect(r.ran).toContain('-e CATALOG_IMPORT_LIVE=1');
    expect(r.ran).toContain('--profile live ');
    const env = readFileSync(join(root, 'env.log'), 'utf8');
    expect(env).not.toContain('keyif_restore_rehearsal');
    expect(env).not.toContain(RO_ID);
    expect(env).not.toMatch(/CATALOG_IMPORT_REHEARSAL/);
  });
});

describe('--kind surface (CV2-16b1a)', () => {
  const sc = () => join(root, 'scratch');
  const surface = (mode: string, extra: string[] = [], env: Record<string, string> = {}) =>
    wrapper([mode, '--kind', 'surface', ...extra], env);
  const writeArgs = ['--plan-sha256', SHA, '--ack', ACK, '--yes'];

  it('passes the surface flags through with the bulk rules: canary, wave, batch, live profile', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const plan = await surface('plan');
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(/importer plan --profile live .*--kind surface/);
    // CV2-16b1b: `--set` is passed through unchanged.
    const w1b = await surface('plan', ['--set', 'w1b']);
    expect(w1b.code, w1b.err).toBe(0);
    expect(w1b.ran).toMatch(/--kind surface --set w1b/);
    const canary = await surface('apply', [...writeArgs, '--max-chunks', '1']);
    expect(canary.code, canary.err).toBe(0);
    expect(canary.ran).toContain('--max-chunks 1');
    const rest = await surface('apply', [...writeArgs, '--after-canary', CANARY]);
    expect(rest.ran).toContain(`--after-canary ${CANARY}`);
    const upload = await surface('upload', [
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(upload.code, upload.err).toBe(0);
    expect(upload.ran).toContain(`-v ${realpathSync(sc())}/out:/scratch/out:rw`);
    const wave = await surface('deactivate', [...writeArgs, '--wave']);
    expect(wave.code, wave.err).toBe(0);
    expect(wave.ran).toMatch(/--kind surface --wave --yes/);
    const one = await surface('rollback', [...writeArgs, '--batch', CANARY]);
    expect(one.ran).toContain(`--batch ${CANARY}`);
  });

  it('apply needs the api RUNNING on this image, as the bulk kind', async () => {
    const r = await surface('apply', writeArgs, { STUB_API_ID: '' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/it is down/);
    expect(r.ran).toBe('');
  });

  it('verify runs offline with out/ the only writable part of the scratch directory', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const r = await surface('verify', ['--scratch', sc()]);
    expect(r.code, r.err).toBe(0);
    expect(r.ran).toMatch(/^OFFLINE: run --rm --network none --read-only /m);
    expect(r.ran).toContain(`-v ${realpathSync(sc())}/out:/scratch/out:rw`);
    expect(r.ran).toMatch(/ verify --scratch \/scratch .*--kind surface/);
    rmSync(join(sc(), 'out'), { recursive: true, force: true });
    expect((await surface('verify', ['--scratch', sc()])).err).toMatch(/needs a writable/);
  });

  it('refuses generate, the scratch profile, --purge-objects, chunk flags and a kill switch without its target', async () => {
    const cases: [string[], RegExp][] = [
      [['generate', '--kind', 'surface', '--scratch', sc()], /unknown mode 'generate'/],
      [['render', '--kind', 'surface', '--scratch', sc()], /unknown mode 'render'/],
      [['plan', '--kind', 'surface', '--profile', 'scratch'], /--profile is fixed to 'live'/],
      [
        ['rollback', '--kind', 'surface', ...writeArgs, '--wave', '--purge-objects'],
        /unsupported argument '--purge-objects'/,
      ],
      [['stage', '--kind', 'surface', '--scratch', sc()], /--kind surface works with/],
      [['probe', '--kind', 'surface', ...writeArgs], /--kind surface works with/],
      [['plan', '--kind', 'surface', '--chunk-products', '5'], /--chunk-products belongs to/],
      [
        [
          'upload',
          '--kind',
          'surface',
          '--scratch',
          sc(),
          '--chunk',
          '1',
          '--upload-plan-sha256',
          SHA,
          '--ack',
          ACK,
          '--yes',
        ],
        /--chunk belongs to upload --kind bulk/,
      ],
      [
        ['deactivate', '--kind', 'surface', ...writeArgs],
        /deactivate --kind surface needs --batch ID or --wave/,
      ],
      [
        ['deactivate', '--kind', 'surface', '--wave', 'new', ...writeArgs],
        /--wave takes no value with --kind surface/,
      ],
      [
        ['upload', '--kind', 'surface', '--upload-plan-sha256', SHA, '--ack', ACK, '--yes'],
        /upload --kind surface needs --scratch/,
      ],
      [
        ['plan', '--kind', 'surface', '--metadata', 'embedded'],
        /--kind surface has no embedded metadata/,
      ],
    ];
    for (const [args, text] of cases) {
      const r = await wrapper(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(text);
      expect(r.ran).toBe('');
    }
  });

  it('the rehearsal accepts the surface kind for its fixed modes', async () => {
    const r = await surface('upload', [
      '--rehearsal',
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--rehearsal works with plan, report/);
  });
});

describe('--kind object (CV2-16c1)', () => {
  const sc = () => join(root, 'scratch');
  const object = (mode: string, extra: string[] = [], env: Record<string, string> = {}) =>
    wrapper([mode, '--kind', 'object', ...extra], env);
  const writeArgs = ['--plan-sha256', SHA, '--ack', ACK, '--yes'];

  it('passes the object flags through with the bulk rules: canary, wave, batch, live profile', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const plan = await object('plan');
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(/importer plan --profile live .*--kind object/);
    const canary = await object('apply', [...writeArgs, '--max-chunks', '1']);
    expect(canary.code, canary.err).toBe(0);
    expect(canary.ran).toContain('--max-chunks 1');
    const rest = await object('apply', [...writeArgs, '--after-canary', CANARY]);
    expect(rest.ran).toContain(`--after-canary ${CANARY}`);
    const upload = await object('upload', [
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(upload.code, upload.err).toBe(0);
    expect(upload.ran).toContain(`-v ${realpathSync(sc())}/out:/scratch/out:rw`);
    const wave = await object('deactivate', [...writeArgs, '--wave']);
    expect(wave.code, wave.err).toBe(0);
    expect(wave.ran).toMatch(/--kind object --wave --yes/);
    const one = await object('rollback', [...writeArgs, '--batch', CANARY]);
    expect(one.ran).toContain(`--batch ${CANARY}`);
  });

  it('CV2-04g S3: --set c1|rec selects the object wave and is passed through unchanged; another value is refused', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const plan = await object('plan', ['--set', 'rec']);
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(/--kind object --set rec/);
    const canary = await object('apply', [...writeArgs, '--max-chunks', '1', '--set', 'rec']);
    expect(canary.code, canary.err).toBe(0);
    expect(canary.ran).toMatch(
      /--kind object --set rec .*--max-chunks 1|--max-chunks 1 .*--set rec/,
    );
    const wave = await object('deactivate', [...writeArgs, '--wave', '--set', 'rec']);
    expect(wave.code, wave.err).toBe(0);
    expect(wave.ran).toContain('--set rec');
    const verify = await object('verify', ['--scratch', sc(), '--set', 'rec']);
    expect(verify.code, verify.err).toBe(0);
    expect(verify.ran).toContain('--set rec');
    const c1 = await object('plan', ['--set', 'c1']);
    expect(c1.code, c1.err).toBe(0);
    for (const [args, text] of [
      [['plan', '--kind', 'object', '--set', 'w1a'], /--set must be c1 or rec with --kind object/],
      [['plan', '--kind', 'surface', '--set', 'rec'], /--set must be w1a or w1b/],
      [['plan', '--kind', 'bulk', '--set', 'rec'], /--set belongs to --kind surface or object/],
    ] as [string[], RegExp][]) {
      const r = await wrapper(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toMatch(text);
      expect(r.ran).toBe('');
    }
  });

  it('apply needs the api RUNNING on this image, as the bulk kind', async () => {
    const r = await object('apply', writeArgs, { STUB_API_ID: '' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/it is down/);
    expect(r.ran).toBe('');
  });

  it('verify runs offline with out/ the only writable part of the scratch directory', async () => {
    mkdirSync(join(sc(), 'out'), { recursive: true });
    const r = await object('verify', ['--scratch', sc()]);
    expect(r.code, r.err).toBe(0);
    expect(r.ran).toMatch(/^OFFLINE: run --rm --network none --read-only /m);
    expect(r.ran).toContain(`-v ${realpathSync(sc())}/out:/scratch/out:rw`);
    expect(r.ran).toMatch(/ verify --scratch \/scratch .*--kind object/);
    rmSync(join(sc(), 'out'), { recursive: true, force: true });
    expect((await object('verify', ['--scratch', sc()])).err).toMatch(/needs a writable/);
  });

  it('refuses an out/ that is a symlink, also to a directory outside the scratch directory (S4)', async () => {
    rmSync(join(sc(), 'out'), { recursive: true, force: true });
    const outside = join(root, 'elsewhere');
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(sc(), 'out'));
    try {
      for (const mode of ['verify', 'upload'] as const) {
        const extra = mode === 'upload' ? ['--upload-plan-sha256', SHA, '--ack', ACK, '--yes'] : [];
        const r = await object(mode, ['--scratch', sc(), ...extra]);
        expect(r.code, mode).toBe(1);
        expect(r.err).toMatch(/must not be a symlink/);
        expect(r.ran).toBe('');
      }
      // The same guard protects the surface and bulk kinds (shared branch).
      const surface = await wrapper(['verify', '--kind', 'surface', '--scratch', sc()]);
      expect(surface.err).toMatch(/must not be a symlink/);
    } finally {
      rmSync(join(sc(), 'out'), { force: true });
    }
  });

  it('refuses freeze, the scratch profile, --purge-objects, chunk flags and a kill switch without its target', async () => {
    const cases: [string[], RegExp][] = [
      [['freeze', '--kind', 'object', '--scratch', sc()], /unknown mode 'freeze'/],
      [['render', '--kind', 'object', '--scratch', sc()], /unknown mode 'render'/],
      [['plan', '--kind', 'object', '--profile', 'scratch'], /--profile is fixed to 'live'/],
      [
        ['rollback', '--kind', 'object', ...writeArgs, '--wave', '--purge-objects'],
        /unsupported argument '--purge-objects'/,
      ],
      [['stage', '--kind', 'object', '--scratch', sc()], /--kind object works with/],
      [['probe', '--kind', 'object', ...writeArgs], /--kind object works with/],
      [['plan', '--kind', 'object', '--chunk-products', '5'], /--chunk-products belongs to/],
      [
        [
          'upload',
          '--kind',
          'object',
          '--scratch',
          sc(),
          '--chunk',
          '1',
          '--upload-plan-sha256',
          SHA,
          '--ack',
          ACK,
          '--yes',
        ],
        /--chunk belongs to upload --kind bulk/,
      ],
      [
        ['deactivate', '--kind', 'object', ...writeArgs],
        /deactivate --kind object needs --batch ID or --wave/,
      ],
      [
        ['deactivate', '--kind', 'object', '--wave', 'new', ...writeArgs],
        /--wave takes no value with --kind object/,
      ],
      [
        ['upload', '--kind', 'object', '--upload-plan-sha256', SHA, '--ack', ACK, '--yes'],
        /upload --kind object needs --scratch/,
      ],
      [
        ['plan', '--kind', 'object', '--metadata', 'embedded'],
        /--kind object has no embedded metadata/,
      ],
    ];
    for (const [args, text] of cases) {
      const r = await wrapper(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(text);
      expect(r.ran).toBe('');
    }
  });

  it('the rehearsal accepts the object kind for its fixed modes', async () => {
    const r = await object('upload', [
      '--rehearsal',
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--rehearsal works with plan, report/);
  });
});

describe('--kind slug-refold (CV2-17)', () => {
  const refold = (mode: string, extra: string[] = [], env: Record<string, string> = {}) =>
    wrapper([mode, '--kind', 'slug-refold', ...extra], env);
  const ROWS = 'b'.repeat(64);
  const RUN = '33333333-3333-3333-3333-333333333333';

  it('passes plan, apply and revert through on the live profile', async () => {
    const plan = await refold('plan', ['--scope', 'importer', '--only', 'ambientcg:tiles071']);
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(
      /importer plan --profile live .*--kind slug-refold --scope importer --only ambientcg:tiles071/,
    );
    const apply = await refold('apply', [
      '--scope',
      'vendor',
      '--plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(apply.code, apply.err).toBe(0);
    expect(apply.ran).toMatch(
      /importer apply --profile live .*--kind slug-refold --scope vendor --yes/,
    );
    const revert = await refold('revert', [
      '--run',
      RUN,
      '--rows-sha256',
      ROWS,
      '--ack',
      `${RUN}:${ROWS.slice(0, 12)}`,
      '--yes',
    ]);
    expect(revert.code, revert.err).toBe(0);
    expect(revert.ran).toMatch(
      /importer revert --profile live .*--kind slug-refold --run 3{8}-.* --rows-sha256 b{64} --yes/,
    );
  });

  it('apply and revert need the api RUNNING on this image (the former-slug resolver)', async () => {
    const r = await refold(
      'apply',
      ['--scope', 'importer', '--plan-sha256', SHA, '--ack', ACK, '--yes'],
      { STUB_API_ID: '' },
    );
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/it is down/);
    expect(r.ran).toBe('');
  });

  it('refuses foreign flags, a missing scope, a bad revert ack and the refold flags on other kinds', async () => {
    const cases: [string[], RegExp][] = [
      [['plan', '--kind', 'slug-refold'], /--scope must be importer or vendor/],
      [['plan', '--kind', 'slug-refold', '--scope', 'all'], /--scope must be importer or vendor/],
      [
        ['upload', '--kind', 'slug-refold', '--scope', 'vendor'],
        /works with plan, apply and revert only/,
      ],
      [['plan', '--kind', 'slug-refold', '--scope', 'vendor', '--wave'], /takes --scope, --only/],
      [['plan', '--kind', 'slug-refold', '--scope', 'vendor', '--only', 'a b'], /--only must be/],
      [
        [
          'revert',
          '--kind',
          'slug-refold',
          '--run',
          RUN,
          '--rows-sha256',
          ROWS,
          '--ack',
          ACK,
          '--yes',
        ],
        /--ack of revert must be/,
      ],
      [
        [
          'revert',
          '--kind',
          'slug-refold',
          '--rows-sha256',
          ROWS,
          '--ack',
          `${RUN}:${ROWS.slice(0, 12)}`,
          '--yes',
        ],
        /needs --run RUN_ID/,
      ],
      [
        [
          'revert',
          '--kind',
          'slug-refold',
          '--run',
          RUN,
          '--rows-sha256',
          ROWS,
          '--ack',
          `${RUN}:${ROWS.slice(0, 12)}`,
        ],
        /needs --yes/,
      ],
      [
        ['apply', '--kind', 'slug-refold', '--scope', 'vendor', '--plan-sha256', SHA, '--ack', ACK],
        /needs --yes/,
      ],
      [['plan', '--kind', 'surface', '--scope', 'vendor'], /belong to --kind slug-refold/],
      [
        ['revert', '--kind', 'surface', '--plan-sha256', SHA, '--ack', ACK, '--yes'],
        /revert belongs to --kind slug-refold/,
      ],
      [
        ['plan', '--kind', 'slug-refold', '--scope', 'vendor', '--profile', 'scratch'],
        /--profile is fixed to 'live'/,
      ],
    ];
    for (const [args, text] of cases) {
      const r = await wrapper(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(text);
      expect(r.ran).toBe('');
    }
  });
});

describe('--delta openings (CV2-16g1a)', () => {
  const sc = () => join(root, 'scratch');
  const BATCH = '33333333-3333-3333-3333-333333333333';
  const delta = (mode: string, extra: string[] = [], env: Record<string, string> = {}) =>
    wrapper([mode, '--delta', 'openings', ...extra], env);
  const writeArgs = ['--plan-sha256', SHA, '--ack', ACK, '--yes'];

  it('passes the scratch directory to the importer as --delta-dir, never as --scratch, and keeps the live profile', async () => {
    const plan = await delta('plan', ['--scratch', sc()]);
    expect(plan.code, plan.err).toBe(0);
    expect(plan.ran).toMatch(/importer plan --profile live --delta-dir \/scratch --delta openings/);
    expect(plan.ran).not.toContain('--scratch /scratch');
    expect(plan.ran).toContain(`-v ${realpathSync(sc())}:/scratch:ro`);
    expect(plan.ran).not.toContain(':/scratch/out:rw');
    const report = await delta('report', ['--scratch', sc()]);
    expect(report.code, report.err).toBe(0);
  });

  it('verify runs offline (no network) and passes --freeze through', async () => {
    const r = await delta('verify', ['--scratch', sc(), '--freeze']);
    expect(r.code, r.err).toBe(0);
    expect(r.ran).toMatch(/OFFLINE: .*--network none/);
    expect(r.ran).toContain('--delta openings');
    expect(r.ran).toContain('--freeze');
  });

  it('apply: the canary (--hidden --only) and the rest (--hidden --after-canary) pass through; the api image must match', async () => {
    const canary = await delta('apply', [
      '--scratch',
      sc(),
      ...writeArgs,
      '--hidden',
      '--only',
      'kapi-duz-mese-86',
    ]);
    expect(canary.code, canary.err).toBe(0);
    expect(canary.ran).toContain('--hidden');
    expect(canary.ran).toContain('--only kapi-duz-mese-86');
    const rest = await delta('apply', [
      '--scratch',
      sc(),
      ...writeArgs,
      '--hidden',
      '--after-canary',
      BATCH,
    ]);
    expect(rest.code, rest.err).toBe(0);
    expect(rest.ran).toContain(`--after-canary ${BATCH}`);
    const other = await delta(
      'apply',
      ['--scratch', sc(), ...writeArgs, '--hidden', '--only', 'kapi-duz-mese-86'],
      {
        STUB_SERVING: 'sha256:other',
      },
    );
    expect(other.code).toBe(1);
    expect(other.err).toMatch(/another image/);
    expect(other.ran).toBe('');
  });

  it.each([
    ['without --hidden (live)', ['--only', 'kapi-duz-mese-86'], /needs --hidden/],
    ['with neither --only nor --after-canary', ['--hidden'], /exactly one of --only/],
    [
      'with a --only that is not the canary',
      ['--hidden', '--only', 'kapi-duz-mese-76'],
      /exactly the canary/,
    ],
    [
      'with the canary plus another id',
      ['--hidden', '--only', 'kapi-duz-mese-86,kapi-duz-mese-76'],
      /exactly the canary/,
    ],
  ])('refuses a live apply %s', async (_name, extra, text) => {
    const r = await delta('apply', ['--scratch', sc(), ...writeArgs, ...(extra as string[])]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(text);
    expect(r.ran).toBe('');
  });

  it('kill switch and rollback take --batch and no scratch directory', async () => {
    for (const mode of ['reactivate', 'deactivate', 'rollback']) {
      const r = await delta(mode, [...writeArgs, '--batch', BATCH]);
      expect(r.code, `${mode}: ${r.err}`).toBe(0);
      expect(r.ran).toContain(`--batch ${BATCH}`);
      expect(r.ran).toContain('--delta openings');
    }
    expect((await delta('rollback', writeArgs)).err).toMatch(/needs --batch ID/);
  });

  it.each([
    [
      'another delta',
      ['plan', '--delta', 'windows', '--scratch', '__S__'],
      /only accepts 'openings'/,
    ],
    [
      'another kind',
      ['plan', '--delta', 'openings', '--kind', 'bulk', '--scratch', '__S__'],
      /seed kind's/,
    ],
    ['plan without the delta directory', ['plan', '--delta', 'openings'], /needs --scratch/],
    [
      '--hidden outside apply',
      ['plan', '--delta', 'openings', '--scratch', '__S__', '--hidden'],
      /belong to apply --delta openings/,
    ],
    [
      '--only outside apply',
      ['plan', '--delta', 'openings', '--scratch', '__S__', '--only', 'a'],
      /belong to apply --delta openings/,
    ],
    [
      'a malformed --only',
      [
        'apply',
        '--delta',
        'openings',
        '--scratch',
        '__S__',
        '--only',
        'a b',
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /comma-separated list of model ids/,
    ],
    [
      '--only with --after-canary',
      [
        'apply',
        '--delta',
        'openings',
        '--scratch',
        '__S__',
        '--only',
        'a',
        '--after-canary',
        BATCH,
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /two applies, never one/,
    ],
    [
      '--freeze outside verify',
      ['plan', '--delta', 'openings', '--scratch', '__S__', '--freeze'],
      /--freeze belongs to verify/,
    ],
    [
      '--hidden without the delta',
      [
        'apply',
        '--kind',
        'seed',
        '--scratch',
        '__S__',
        '--hidden',
        '--plan-sha256',
        SHA,
        '--ack',
        ACK,
        '--yes',
      ],
      /belong to --delta openings/,
    ],
    [
      '--wave',
      ['plan', '--delta', 'openings', '--scratch', '__S__', '--wave'],
      /takes no --metadata, --wave/,
    ],
    [
      'upload needs the digest ack',
      ['stage', '--delta', 'openings', '--scratch', '__S__'],
      /works with verify, plan/,
    ],
  ])('refuses %s', async (_name, args, text) => {
    const r = await wrapper((args as string[]).map((a) => (a === '__S__' ? sc() : a)));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(text);
    expect(r.ran).toBe('');
  });

  describe('--set g1a|g1b|g2a|g3a (CV2-16g3a, CV2-16g2a, CV2-16g1b)', () => {
    const G3A_CANARY = 'perde-santuk-tul-ekru-200';
    it('passes --set through every delta mode; the default (no --set) stays g1a', async () => {
      for (const mode of ['plan', 'report']) {
        const r = await delta(mode, ['--scratch', sc(), '--set', 'g3a']);
        expect(r.code, r.err).toBe(0);
        expect(r.ran).toContain('--set g3a');
        expect(r.ran).toContain('--delta openings');
      }
      const v = await delta('verify', ['--scratch', sc(), '--set', 'g1a']);
      expect(v.code, v.err).toBe(0);
      expect(v.ran).toContain('--set g1a');
      const plain = await delta('plan', ['--scratch', sc()]);
      expect(plain.ran).not.toContain('--set');
      for (const mode of ['reactivate', 'deactivate', 'rollback']) {
        const r = await delta(mode, [...writeArgs, '--batch', BATCH, '--set', 'g3a']);
        expect(r.code, `${mode}: ${r.err}`).toBe(0);
        expect(r.ran).toContain('--set g3a');
      }
    });
    it('the g3a canary shape passes; the g1a canary is refused for g3a and the reverse', async () => {
      const ok = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g3a',
        '--hidden',
        '--only',
        G3A_CANARY,
      ]);
      expect(ok.code, ok.err).toBe(0);
      expect(ok.ran).toContain(`--only ${G3A_CANARY}`);
      expect(ok.ran).toContain('--set g3a');
      const rest = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g3a',
        '--hidden',
        '--after-canary',
        BATCH,
      ]);
      expect(rest.code, rest.err).toBe(0);
      for (const [set, only, text] of [
        ['g3a', 'kapi-duz-mese-86', /exactly the canary perde-santuk-tul-ekru-200/],
        ['g3a', 'perde-santuk-tul-ekru-140', /exactly the canary perde-santuk-tul-ekru-200/],
        ['g1a', G3A_CANARY, /exactly the canary kapi-duz-mese-86/],
      ] as const) {
        const r = await delta('apply', [
          '--scratch',
          sc(),
          ...writeArgs,
          '--set',
          set,
          '--hidden',
          '--only',
          only,
        ]);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(text);
        expect(r.ran).toBe('');
      }
      const noHidden = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g3a',
        '--only',
        G3A_CANARY,
      ]);
      expect(noHidden.err).toMatch(/needs --hidden/);
    });
    it('the g2a canary shape passes; the g1a and g3a canaries and another g2a size are refused for g2a', async () => {
      const G2A_CANARY = 'pencere-vasistas-beyaz-90x120';
      const ok = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g2a',
        '--hidden',
        '--only',
        G2A_CANARY,
      ]);
      expect(ok.code, ok.err).toBe(0);
      expect(ok.ran).toContain(`--only ${G2A_CANARY}`);
      expect(ok.ran).toContain('--set g2a');
      const rest = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g2a',
        '--hidden',
        '--after-canary',
        BATCH,
      ]);
      expect(rest.code, rest.err).toBe(0);
      for (const [set, only, text] of [
        ['g2a', 'kapi-duz-mese-86', /exactly the canary pencere-vasistas-beyaz-90x120/],
        ['g2a', G3A_CANARY, /exactly the canary pencere-vasistas-beyaz-90x120/],
        [
          'g2a',
          'pencere-vasistas-beyaz-60x120',
          /exactly the canary pencere-vasistas-beyaz-90x120/,
        ],
        ['g1a', G2A_CANARY, /exactly the canary kapi-duz-mese-86/],
        ['g3a', G2A_CANARY, /exactly the canary perde-santuk-tul-ekru-200/],
      ] as const) {
        const r = await delta('apply', [
          '--scratch',
          sc(),
          ...writeArgs,
          '--set',
          set,
          '--hidden',
          '--only',
          only,
        ]);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(text);
        expect(r.ran).toBe('');
      }
      const noHidden = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g2a',
        '--only',
        G2A_CANARY,
      ]);
      expect(noHidden.err).toMatch(/needs --hidden/);
      for (const mode of ['plan', 'report', 'verify']) {
        const r = await delta(mode, ['--scratch', sc(), '--set', 'g2a']);
        expect(r.code, r.err).toBe(0);
        expect(r.ran).toContain('--set g2a');
      }
    });
    it('the g1b canary shape passes; the other canaries and another g1b size are refused for g1b', async () => {
      const G1B_CANARY = 'kapi-barn-lake-90';
      const ok = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g1b',
        '--hidden',
        '--only',
        G1B_CANARY,
      ]);
      expect(ok.code, ok.err).toBe(0);
      expect(ok.ran).toContain(`--only ${G1B_CANARY}`);
      expect(ok.ran).toContain('--set g1b');
      const rest = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g1b',
        '--hidden',
        '--after-canary',
        BATCH,
      ]);
      expect(rest.code, rest.err).toBe(0);
      for (const [set, only, text] of [
        ['g1b', 'kapi-duz-mese-86', /exactly the canary kapi-barn-lake-90/],
        ['g1b', G3A_CANARY, /exactly the canary kapi-barn-lake-90/],
        ['g1b', 'pencere-vasistas-beyaz-90x120', /exactly the canary kapi-barn-lake-90/],
        ['g1b', 'kapi-barn-lake-80', /exactly the canary kapi-barn-lake-90/],
        ['g1a', G1B_CANARY, /exactly the canary kapi-duz-mese-86/],
        ['g2a', G1B_CANARY, /exactly the canary pencere-vasistas-beyaz-90x120/],
        ['g3a', G1B_CANARY, /exactly the canary perde-santuk-tul-ekru-200/],
      ] as const) {
        const r = await delta('apply', [
          '--scratch',
          sc(),
          ...writeArgs,
          '--set',
          set,
          '--hidden',
          '--only',
          only,
        ]);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(text);
        expect(r.ran).toBe('');
      }
      const noHidden = await delta('apply', [
        '--scratch',
        sc(),
        ...writeArgs,
        '--set',
        'g1b',
        '--only',
        G1B_CANARY,
      ]);
      expect(noHidden.err).toMatch(/needs --hidden/);
      for (const mode of ['plan', 'report', 'verify']) {
        const r = await delta(mode, ['--scratch', sc(), '--set', 'g1b']);
        expect(r.code, r.err).toBe(0);
        expect(r.ran).toContain('--set g1b');
      }
    });
    it('refuses an unknown set and --set outside --delta openings or surface/object', async () => {
      const unknown = await delta('plan', ['--scratch', sc(), '--set', 'g4']);
      expect(unknown.code).toBe(1);
      expect(unknown.err).toMatch(/--set must be g1a, g1b, g2a or g3a/);
      const seed = await wrapper(['plan', '--kind', 'seed', '--scratch', sc(), '--set', 'g3a']);
      expect(seed.code).toBe(1);
      expect(seed.err).toMatch(/--set belongs to --kind surface or object, or --delta openings/);
    });
  });

  it('the rehearsal accepts the delta for its fixed modes only, and plain seed stays refused', async () => {
    mkdirSync(join(root, '.config', 'renoda'), { recursive: true });
    chmodSync(join(root, '.config', 'renoda'), 0o700);
    const upload = await delta('upload', [
      '--rehearsal',
      '--scratch',
      sc(),
      '--upload-plan-sha256',
      SHA,
      '--ack',
      ACK,
      '--yes',
    ]);
    expect(upload.code).toBe(1);
    expect(upload.err).toMatch(/--rehearsal works with plan, report/);
    const seed = await wrapper(['plan', '--kind', 'seed', '--rehearsal', '--scratch', sc()]);
    expect(seed.code).toBe(1);
    expect(seed.err).toMatch(/or --delta openings, only/);
  });
});
