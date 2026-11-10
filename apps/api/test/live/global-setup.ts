import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Resets the shared per-run spend total (see `recordLiveSpend` in guard.ts). Workers inherit the env var. */
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'keyif-ai-live-'));
  const file = join(dir, 'spend.json');
  writeFileSync(file, '0');
  process.env.AI_LIVE_SPEND_FILE = file;
  return () => rmSync(dir, { recursive: true, force: true });
}
