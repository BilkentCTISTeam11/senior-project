#!/usr/bin/env node
// CV2-16b1b §3.1: thin launcher for the allow-listed surface fetch (run by hand on the Mac).
// Usage: node tools/catalog-cv216/surfaces/fetch.mjs --source ambientcg|polyhaven [--only <key>] [--terms-only] ...
// All logic lives in apps/worker/src/catalog-import/surface-fetch.ts (unit-tested offline).
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const worker = join(repo, 'apps/worker');
const child = spawn(
  process.execPath,
  [
    '--import',
    'tsx',
    join(worker, 'src/catalog-import/surface-fetch-cli.ts'),
    ...process.argv.slice(2),
  ],
  { cwd: worker, stdio: 'inherit' },
);
child.on('error', (e) => {
  process.stderr.write(`fetch.mjs: ${e.message}\n`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
