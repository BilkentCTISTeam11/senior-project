import { describe, expect, it } from 'vitest';
import { FORBIDDEN_MATCHER_ENV, loadMatcherConfig, matcherEnvProblems, sizeAutoFlags, sizeAutoModeOf } from './config.js';

const base = { DATABASE_URL: 'postgresql://matcher@db/keyif' };
const s3 = { S3_ENDPOINT: 'https://r2.example', S3_PRIVATE_BUCKET: 'renoda-private', S3_MATCHER_ACCESS_KEY_ID: 'id', S3_MATCHER_SECRET_ACCESS_KEY: 'secret' };

describe('matcher environment (M9-4 §3.1)', () => {
  it('is off by default and needs only the database', () => {
    const config = loadMatcherConfig(base);
    expect(config).toMatchObject({ ROOM_MATCH_ENABLED: false, REDIS_URL: 'redis://localhost:6379' });
    expect(config.S3_PRIVATE_BUCKET).toBeUndefined();
    expect(loadMatcherConfig({ ...base, ROOM_MATCH_ENABLED: 'true' }).ROOM_MATCH_ENABLED).toBe(true);
  });
  it('ROOM_MATCH_SIZE_AUTO_AMBIGUOUS is off by default and read like the other booleans', () => {
    expect(loadMatcherConfig(base).ROOM_MATCH_SIZE_AUTO_AMBIGUOUS).toBe(false);
    expect(loadMatcherConfig({ ...base, ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: 'true' }).ROOM_MATCH_SIZE_AUTO_AMBIGUOUS).toBe(true);
    expect(loadMatcherConfig({ ...base, ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: '0' }).ROOM_MATCH_SIZE_AUTO_AMBIGUOUS).toBe(false);
  });
  it('ROOM_MATCH_SIZE_AUTO_MODE: the two older booleans are aliases while it is unset, it wins when set, a bad value is refused', () => {
    const mode = (env: Record<string, string>) => sizeAutoModeOf(loadMatcherConfig({ ...base, ...env }));
    expect(mode({})).toBe('off');
    expect(mode({ ROOM_MATCH_SIZE_AUTO: 'true' })).toBe('exact');
    expect(mode({ ROOM_MATCH_SIZE_AUTO: 'true', ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: 'true' })).toBe('exact-ambiguous');
    expect(mode({ ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: 'true' })).toBe('off'); // the flag alone does nothing
    expect(mode({ ROOM_MATCH_SIZE_AUTO_MODE: 'fits' })).toBe('fits');
    expect(mode({ ROOM_MATCH_SIZE_AUTO_MODE: 'fits', ROOM_MATCH_SIZE_AUTO: 'true' })).toBe('fits');
    expect(mode({ ROOM_MATCH_SIZE_AUTO_MODE: 'off', ROOM_MATCH_SIZE_AUTO: 'true' })).toBe('off');
    expect(mode({ ROOM_MATCH_SIZE_AUTO_MODE: ' ', ROOM_MATCH_SIZE_AUTO: 'true' })).toBe('exact'); // blank = unset (compose passes empty strings)
    expect(() => loadMatcherConfig({ ...base, ROOM_MATCH_SIZE_AUTO_MODE: 'everything' })).toThrow(/ROOM_MATCH_SIZE_AUTO_MODE/);
    expect(sizeAutoFlags('off')).toEqual({ sizeAuto: false, sizeAutoAmbiguous: false, sizeAutoFits: false });
    expect(sizeAutoFlags('exact')).toEqual({ sizeAuto: true, sizeAutoAmbiguous: false, sizeAutoFits: false });
    expect(sizeAutoFlags('exact-ambiguous')).toEqual({ sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: false });
    expect(sizeAutoFlags('fits')).toEqual({ sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true });
  });
  it('treats blank bucket settings as unset (compose passes empty strings)', () => {
    expect(loadMatcherConfig({ ...base, S3_PRIVATE_BUCKET: ' ', S3_MATCHER_ACCESS_KEY_ID: '', S3_ENDPOINT: '' }).S3_PRIVATE_BUCKET).toBeUndefined();
  });
  it('accepts the three bucket settings together and refuses a partial set', () => {
    expect(loadMatcherConfig({ ...base, ...s3 }).S3_MATCHER_ACCESS_KEY_ID).toBe('id');
    expect(() => loadMatcherConfig({ ...base, S3_PRIVATE_BUCKET: 'b' })).toThrow(/together or not at all/);
    expect(() => loadMatcherConfig({ ...base, ...s3, S3_MATCHER_SECRET_ACCESS_KEY: '' })).toThrow(/together or not at all/);
    expect(() => loadMatcherConfig({ ...base, ...s3, S3_ENDPOINT: '' })).toThrow(/S3_ENDPOINT/);
  });
  it('refuses to start with a secret that belongs to another service, naming the variable and never its value', () => {
    for (const name of FORBIDDEN_MATCHER_ENV) {
      const problems = matcherEnvProblems({ ...base, [name]: 'super-secret-value' });
      expect(problems).toEqual([`${name} must not be set in the matcher environment`]);
      expect(() => loadMatcherConfig({ ...base, [name]: 'super-secret-value' })).toThrow(name);
      try { loadMatcherConfig({ ...base, [name]: 'super-secret-value' }); } catch (e) { expect(String(e)).not.toContain('super-secret-value'); }
    }
  });
  it('lists the API private key, the asset write key and the fal and JWT secrets as forbidden', () => {
    for (const name of ['S3_PRIVATE_SECRET_ACCESS_KEY', 'S3_SECRET_ACCESS_KEY', 'FAL_KEY', 'JWT_ACCESS_SECRET']) expect(FORBIDDEN_MATCHER_ENV).toContain(name);
  });
  it('requires a database URL only while the matcher is on', () => {
    expect(() => loadMatcherConfig({ ROOM_MATCH_ENABLED: 'true' })).toThrow(/DATABASE_URL/);
    expect(loadMatcherConfig({}).ROOM_MATCH_ENABLED).toBe(false); // an idle matcher needs nothing
  });
  it('in production also refuses any variable that looks like a credential, except its own S3_MATCHER_* pair', () => {
    for (const name of ['ADMIN_PASSWORD', 'MAPTILER_API_KEY', 'POSTGRES_PASSWORD', 'CLOUDFLARE_TUNNEL_TOKEN', 'CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS']) {
      expect(() => loadMatcherConfig({ ...base, NODE_ENV: 'production', [name]: 'x' })).toThrow(name);
    }
    expect(loadMatcherConfig({ ...base, ...s3, NODE_ENV: 'production' }).S3_MATCHER_SECRET_ACCESS_KEY).toBe('secret');
    expect(loadMatcherConfig({ ...base, GITHUB_TOKEN: 'dev-only' }).ROOM_MATCH_ENABLED).toBe(false); // development machines are not policed by name
  });
  it('takes the embedder model path and its sha256 together or not at all', () => {
    const sha = 'a'.repeat(64);
    expect(loadMatcherConfig({ ...base, ROOM_MATCH_EMBEDDER_MODEL: '/models/m.onnx', ROOM_MATCH_EMBEDDER_SHA256: sha })).toMatchObject({ ROOM_MATCH_EMBEDDER_MODEL: '/models/m.onnx', ROOM_MATCH_EMBEDDER_SHA256: sha });
    expect(loadMatcherConfig({ ...base, ROOM_MATCH_EMBEDDER_MODEL: ' ', ROOM_MATCH_EMBEDDER_SHA256: '' }).ROOM_MATCH_EMBEDDER_MODEL).toBeUndefined();
    expect(() => loadMatcherConfig({ ...base, ROOM_MATCH_EMBEDDER_MODEL: '/models/m.onnx' })).toThrow(/EMBEDDER_MODEL and ROOM_MATCH_EMBEDDER_SHA256/);
    expect(() => loadMatcherConfig({ ...base, ROOM_MATCH_EMBEDDER_MODEL: '/m.onnx', ROOM_MATCH_EMBEDDER_SHA256: 'xyz' })).toThrow(/SHA256/);
  });
});
