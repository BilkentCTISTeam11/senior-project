import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * LV-8e guard: the web declares `design-zones-v1` but cannot render or price ceiling zones until the 8e-3 web work merges, so no
 * production-facing env example may enable a DESIGN_* flag. Flip this guard on purpose (with the web work) when a flag is turned on.
 */
const REPO = join(__dirname, '../../../..');
describe.each(['.env.example', 'infra/.env.production.example'])('%s', (file) => {
  const text = readFileSync(join(REPO, file), 'utf8');
  it.each(['DESIGN_ZONES_ENABLED', 'DESIGN_WALLS_ENABLED', 'DESIGN_OPENINGS_ENABLED', 'DESIGN_WALL_OPENINGS_ENABLED'])('%s is present and false', (flag) => {
    const line = text.split('\n').find((l) => l.startsWith(`${flag}=`));
    expect(line).toBe(`${flag}=false`);
  });
  it('enables no DESIGN_* flag anywhere', () => {
    expect(text.split('\n').filter((l) => /^DESIGN_\w+_ENABLED\s*=\s*(true|1)\b/i.test(l))).toEqual([]);
  });
  // LV-8k: the wall thickness flag is off in every example until the wall panel field ships.
  it('WALL_THICKNESS_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('WALL_THICKNESS_ENABLED='))).toBe('WALL_THICKNESS_ENABLED=false');
  });
  // CV3-10: the wall treatments flag is off in every example until the owner round.
  it('WALL_TREATMENTS_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('WALL_TREATMENTS_ENABLED='))).toBe('WALL_TREATMENTS_ENABLED=false');
  });
  // S1-01: the saved cameras flag is off in every example until the owner turns it on.
  it('SAVED_CAMERAS_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('SAVED_CAMERAS_ENABLED='))).toBe('SAVED_CAMERAS_ENABLED=false');
  });
  // PRO-V1-25: sample requests stay off in every example until the legal texts of section 9 are in force; the condition is written beside it.
  it('SAMPLE_REQUESTS_ENABLED is present and false, with its condition above it', () => {
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.startsWith('SAMPLE_REQUESTS_ENABLED='));
    expect(lines[at]).toBe('SAMPLE_REQUESTS_ENABLED=false');
    expect(lines.slice(at - 3, at).join(' ')).toContain('seller agreement 15.1 is over (PRO-V1-25 section 9)');
  });
  // CV3-11: the light lines flag is off in every example until the owner round.
  it('LIGHT_LINES_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('LIGHT_LINES_ENABLED='))).toBe('LIGHT_LINES_ENABLED=false');
  });
  // PRO-V1-8: off-platform products are off in every example until both parts of the task are live.
  it('EXTERNAL_PRODUCTS_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('EXTERNAL_PRODUCTS_ENABLED='))).toBe('EXTERNAL_PRODUCTS_ENABLED=false');
  });
  // PRO-V1-7b: stored renders are off in every example until both parts of the task are live.
  it('PROJECT_RENDERS_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('PROJECT_RENDERS_ENABLED='))).toBe('PROJECT_RENDERS_ENABLED=false');
  });
  // PRO-V2-12: electrical points are off in every example until the sheet is live.
  it('ELECTRICAL_PLAN_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('ELECTRICAL_PLAN_ENABLED='))).toBe('ELECTRICAL_PLAN_ENABLED=false');
  });
  // PRO-V1-24: the moodboard is off in every example until all four parts of the task are live.
  it('MOODBOARD_ENABLED is present and false', () => {
    expect(text.split('\n').find((l) => l.startsWith('MOODBOARD_ENABLED='))).toBe('MOODBOARD_ENABLED=false');
  });
});

/** A `VITE_*` line in the server's env file does nothing unless compose passes it to the web image and the Dockerfile takes it. */
describe.each(['VITE_DECLARE_BEDDING_DRAPE', 'VITE_AREA_LISTS', 'VITE_FRAME_PROFILE'])('%s (web build flag)', (flag) => {
  const lines = (file: string) => readFileSync(join(REPO, file), 'utf8').split('\n').map((l) => l.trim());
  it('reaches the web build through compose and the Dockerfile, before the build step', () => {
    expect(lines('infra/docker-compose.tunnel.yml')).toContain(`${flag}: $` + `{${flag}:-}`);
    const docker = lines('infra/docker/web.Dockerfile');
    const arg = docker.indexOf(`ARG ${flag}=`);
    const env = docker.indexOf(`ENV ${flag}=$${flag}`);
    const build = docker.findIndex((l) => l.includes('@keyif/web exec vite build'));
    expect(arg).toBeGreaterThan(-1);
    expect(env).toBeGreaterThan(arg);
    expect(build).toBeGreaterThan(env);
  });
  it.each(['.env.example', 'infra/.env.production.example'])('is empty (off) in %s', (file) => {
    expect(lines(file)).toContain(`${flag}=`);
  });
});

/** CV3-09a: the storage flag is documented and off in every example until the storage editor ships. */
describe.each(['.env.example', 'infra/.env.production.example'])('%s (CV3-09a)', (file) => {
  it('CUSTOM_STORAGE_ENABLED is present and false', () => {
    const text = readFileSync(join(REPO, file), 'utf8');
    expect(text.split('\n').find((l) => l.startsWith('CUSTOM_STORAGE_ENABLED='))).toBe('CUSTOM_STORAGE_ENABLED=false');
  });
});
