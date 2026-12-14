/**
 * OC-17 part B2 (security review requirement 6): production runs model-written code only in the `sculpt` sidecar. This pins
 * infra/docker-compose.prod.yml: no Docker socket anywhere, never the local sandbox, the worker on `runner`, and the
 * sidecar's isolation as reviewed. A change here is a deliberate one, with the security review.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const compose = readFileSync(fileURLToPath(new URL('../../../../infra/docker-compose.prod.yml', import.meta.url)), 'utf8');
const tunnel = readFileSync(fileURLToPath(new URL('../../../../infra/docker-compose.tunnel.yml', import.meta.url)), 'utf8');
/** The text of one top-level block under `services:` or `volumes:` (two-space indent), comments removed. */
function block(text: string, name: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).filter((line) => !/^\s*#/.test(line)).join('\n');
}
const noComments = (text: string): string => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

describe('docker-compose.prod.yml', () => {
  it('mounts no Docker socket and gives no service the docker group or privileges', () => {
    expect(noComments(compose)).not.toMatch(/docker\.sock|\/var\/run\/docker|privileged:\s*true|group_add|DOCKER_HOST/);
    expect(noComments(tunnel)).not.toMatch(/docker\.sock|\/var\/run\/docker|privileged:\s*true|group_add|DOCKER_HOST/);
  });

  it('never selects the local sandbox, and the worker runs sculpt steps only through the sidecar', () => {
    for (const text of [compose, tunnel]) {
      expect(noComments(text)).not.toMatch(/SCULPT_MODE:\s*['"]?local|SCULPT_LOCAL_ALLOW|SCULPT_DOCKER_BIN|SCULPT_PYTHON_IMAGE|SCULPT_FORMA_IMAGE|FORMA_BIN/);
    }
    const worker = block(compose, 'worker');
    expect(worker).toMatch(/\n {6}SCULPT_MODE: runner\n/);
    expect(worker).toContain('SCULPT_RUNNER_TOKEN: ${SCULPT_RUNNER_TOKEN:?');
    expect(worker).toContain('SCULPT_SOCKET_PATH: /run/keyif-sculpt/sculpt.sock');
    expect(worker).toContain('- sculpt-socket:/run/keyif-sculpt');
    expect(worker).toContain('NODE_ENV: production');
    // SCULPT_MODE is set in exactly one place: the worker's own block.
    expect(noComments(compose).match(/SCULPT_MODE:/g)).toHaveLength(1);
  });

  it('runs the sidecar with no network, credentials or Docker, a read-only root, three capabilities and its limits', () => {
    const sculpt = block(compose, 'sculpt');
    expect(sculpt).not.toBe('');
    for (const line of [
      "user: '0:0'", 'network_mode: none', 'read_only: true', '- /work:size=256m,nr_inodes=1024,uid=10003,gid=10031,mode=0770,noexec,nosuid,nodev',
      'cap_drop:\n      - ALL', 'cap_add:\n      - SETUID\n      - SETGID\n      - KILL\n', 'security_opt:\n      - no-new-privileges:true', 'ipc: none',
      'pids_limit: 64', 'mem_limit: 2g', 'memswap_limit: 2g', 'cpus: 1', 'core: 0', '- sculpt-socket:/run/keyif-sculpt', 'restart: unless-stopped',
      "command: ['/usr/bin/python3', '-I', '-S', '-B', '/opt/keyif/sculpt-runner.py', '--socket', '/run/keyif-sculpt/sculpt.sock', '--work', '/work']",
      'dockerfile: docker/sculpt.Dockerfile',
    ]) expect(sculpt, line).toContain(line);
    expect(sculpt).not.toMatch(/env_file|ports:|networks:|healthcheck|init: true|privileged|devices:|pid:|extra_hosts/);
    // Its whole environment: the token.
    const environment = /\n {4}environment:\n((?: {6}.*\n)+)/.exec(`${sculpt}\n`)![1]!;
    expect(environment.trim().split('\n').map((line) => line.trim().split(':')[0])).toEqual(['SCULPT_RUNNER_TOKEN']);
    // Only the socket volume.
    expect(/\n {4}volumes:\n((?: {6}.*\n)+)/.exec(`${sculpt}\n`)![1]!.trim()).toBe('- sculpt-socket:/run/keyif-sculpt');
  });

  it('gives the socket volume to the sidecar\'s uid and the worker\'s group only (0750)', () => {
    expect(block(compose, 'sculpt-socket')).toContain('o: size=1m,uid=10003,gid=10001,mode=0750,nodev,nosuid,noexec');
  });

  it('builds the sidecar on the tunnel host like the other images', () => {
    expect(block(tunnel, 'sculpt')).toContain('image: renoda/sculpt:${IMAGE_TAG:-local}');
  });
});
