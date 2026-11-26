import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyOpenApiPlaceholders, OPENAPI_PLACEHOLDERS } from '../openapi-export-env';
import { dotenvDisabled, envFilePaths } from './env-file';

const PROBE = 'KEYIF_DOTENV_PROBE_S7';

describe('KEYIF_NO_DOTENV (owner 2026-11-26): the .env files are read unless it is exactly 1', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
    delete process.env[PROBE];
  });

  it('without the flag (and for any other value) the two files are read as before', () => {
    for (const env of [{}, { KEYIF_NO_DOTENV: '0' }, { KEYIF_NO_DOTENV: 'true' }, { KEYIF_NO_DOTENV: '' }]) {
      expect(dotenvDisabled(env)).toBe(false);
      expect(envFilePaths('/repo/apps/api', env)).toEqual([resolve('/repo/apps/api/.env'), resolve('/repo/.env')]);
    }
  });

  it('with KEYIF_NO_DOTENV=1 no file is named', () => {
    expect(dotenvDisabled({ KEYIF_NO_DOTENV: '1' })).toBe(true);
    expect(envFilePaths('/repo/apps/api', { KEYIF_NO_DOTENV: '1' })).toEqual([]);
  });

  it('through ConfigModule: a dummy .env value is loaded without the flag and not with it', async () => {
    // A throwaway app/root pair inside this package (never the real .env): <dir>/apps/api/.env and <dir>/.env.
    dir = mkdtempSync(join(__dirname, '.env-probe-'));
    const app = join(dir, 'apps', 'api');
    mkdirSync(app, { recursive: true });
    writeFileSync(join(dir, '.env'), `${PROBE}=from-root-file\n`);
    const load = async (env: NodeJS.ProcessEnv) => {
      delete process.env[PROBE];
      const ref = await Test.createTestingModule({
        imports: [ConfigModule.forRoot({ envFilePath: envFilePaths(app, env), ignoreEnvFile: dotenvDisabled(env), cache: false })],
      }).compile();
      const value = ref.get(ConfigService).get<string>(PROBE);
      await ref.close();
      return value;
    };
    expect(await load({})).toBe('from-root-file');
    expect(await load({ KEYIF_NO_DOTENV: '1' })).toBeUndefined();
  });
});

describe('openapi-export placeholders (applied before AppModule only under KEYIF_NO_DOTENV=1)', () => {
  it('fill only what is missing: a value already in the environment is never replaced', () => {
    const env: NodeJS.ProcessEnv = { S3_BUCKET: 'already-set' };
    applyOpenApiPlaceholders(env);
    expect(env.S3_BUCKET).toBe('already-set');
    expect(env.DATABASE_URL).toBe(OPENAPI_PLACEHOLDERS.DATABASE_URL);
    expect(Object.keys(env).sort()).toEqual(Object.keys(OPENAPI_PLACEHOLDERS).sort());
  });
  it('are placeholders, not real values', () => {
    for (const value of Object.values(OPENAPI_PLACEHOLDERS)) expect(value).toMatch(/placeholder|localhost/);
  });
});
