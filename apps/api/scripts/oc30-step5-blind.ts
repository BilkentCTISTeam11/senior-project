/**
 * OC-30 step 5 (`sc-5b`), offline gate: the blind reading's input for each recorded run: the photos as the loop's overviews (the
 * review's own images) under neutral names, and the review's exact text. No AI call, no database.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc30-step5-blind.ts <batch dir> <out dir>
 *
 * Writes `<out>/blind/p<nn>/photo-<i>.jpg` and `question.txt`, and `<out>/key.json` (which run each p<nn> is), kept out of `blind/`.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { AGENT_OVERVIEW_EDGE, overviewPhoto } from '../src/photo-model/agent-tools';
import { reviewQuestionsText, REVIEW_SYSTEM_SC5B } from '../src/photo-model/review-questions';

/** The set's order: front, diagonal, side, then the extra photos. */
const rank = (name: string): string => `${name === 'front.jpg' ? 0 : name === 'diagonal.jpg' ? 1 : name === 'side.jpg' ? 2 : 3}${name}`;

async function main(): Promise<number> {
  const [batch, out] = process.argv.slice(2);
  if (!batch || !out) { console.error('usage: oc30-step5-blind.ts <batch dir> <out dir>'); return 2; }
  // A fixed shuffle, so the folder number says nothing about the run.
  const runs = readdirSync(batch).filter((name) => /^M\d/.test(name)).sort().map((run, i) => ({ run, k: (i * 7 + 3) % 17 })).sort((a, b) => a.k - b.k).map((each) => each.run);
  const key: Record<string, string> = {};
  for (const [i, run] of runs.entries()) {
    const id = `p${String(i + 1).padStart(2, '0')}`;
    key[id] = run;
    const dir = join(out, 'blind', id);
    mkdirSync(dir, { recursive: true });
    const photos = readdirSync(join(batch, run, 'photos')).filter((name) => name.endsWith('.jpg')).sort((a, b) => rank(a).localeCompare(rank(b)));
    for (const [index, name] of photos.entries()) {
      const stored = readFileSync(join(batch, run, 'photos', name));
      const { width, height } = await sharp(stored).metadata();
      writeFileSync(join(dir, `photo-${index}.jpg`), await overviewPhoto(stored, { width: width!, height: height! }, AGENT_OVERVIEW_EDGE, true));
    }
    writeFileSync(join(dir, 'question.txt'), `${REVIEW_SYSTEM_SC5B}\n\n${reviewQuestionsText()}\n`);
    console.log(id, photos.length, 'photos');
  }
  writeFileSync(join(out, 'key.json'), JSON.stringify(key, null, 1));
  return 0;
}
void main().then((code) => { process.exitCode = code; });
