import { describe, expect, it } from 'vitest';
import { seatingGeneratorEnabled, seatingGroupsEnabled } from '../ai/propose/seating-group';
import { targetedMoveEnabled } from '../ai/propose/targeted-move';
import { validateEnv } from './env.schema';

const BASE = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};

describe('AI-29 flags survive env validation', () => {
  it('keeps AI_SEATING_GROUPS / AI_SEATING_GENERATOR so @nestjs/config copies them into process.env (a .env value reaches the readers)', () => {
    const env = validateEnv({ ...BASE, AI_SEATING_GROUPS: '1', AI_SEATING_GENERATOR: '0' });
    expect(env.AI_SEATING_GROUPS).toBe('1');
    expect(env.AI_SEATING_GENERATOR).toBe('0');
    // what the readers see once the validated config is assigned to process.env
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(true);
    expect(seatingGeneratorEnabled({ AI_SEATING_GENERATOR: env.AI_SEATING_GENERATOR })).toBe(false);
    expect(validateEnv({ ...BASE, AI_SEATING_GROUPS: 'on' }).AI_SEATING_GROUPS).toBe('on');
  });
  it('leaves them absent (flag off) when .env does not set them', () => {
    const env = validateEnv({ ...BASE });
    expect('AI_SEATING_GROUPS' in env).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(false);
  });
});

describe('AI-30 flags', () => {
  it('AI_TARGETED_MOVE survives env validation (same plain-string style as AI_SEATING_GROUPS), default off, independent of the seating flag', () => {
    expect('AI_TARGETED_MOVE' in validateEnv({ ...BASE })).toBe(false);
    expect(targetedMoveEnabled({ AI_TARGETED_MOVE: validateEnv({ ...BASE }).AI_TARGETED_MOVE })).toBe(false);
    const env = validateEnv({ ...BASE, AI_TARGETED_MOVE: '1' });
    expect(env.AI_TARGETED_MOVE).toBe('1');
    expect(targetedMoveEnabled({ AI_TARGETED_MOVE: env.AI_TARGETED_MOVE })).toBe(true);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: env.AI_SEATING_GROUPS })).toBe(false);
    expect(validateEnv({ ...BASE, AI_TARGETED_MOVE: 'on' }).AI_TARGETED_MOVE).toBe('on');
  });
  it('AI_CHAT_ENABLED defaults to false (chat ships off); an explicit true/1 turns it on', () => {
    expect(validateEnv({ ...BASE }).AI_CHAT_ENABLED).toBe(false);
    expect(validateEnv({ ...BASE, AI_CHAT_ENABLED: 'true' }).AI_CHAT_ENABLED).toBe(true);
    expect(validateEnv({ ...BASE, AI_CHAT_ENABLED: '1' }).AI_CHAT_ENABLED).toBe(true);
  });
});
