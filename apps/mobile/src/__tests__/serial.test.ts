import { serialized } from '../capture/serial';

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

it('runs the jobs of one key one after the other, whatever their outcome', async () => {
  const log: string[] = [];
  const job = (name: string, fail = false) => async () => {
    log.push(`${name}:start`);
    await tick(5);
    log.push(`${name}:end`);
    if (fail) throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([serialized('k', job('a')), serialized('k', job('b', true)), serialized('k', job('c'))]);
  expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
});

it('different keys run side by side', async () => {
  let running = 0;
  let peak = 0;
  const job = async () => { running++; peak = Math.max(peak, running); await tick(5); running--; };
  await Promise.all([serialized('one', job), serialized('two', job)]);
  expect(peak).toBe(2);
});
