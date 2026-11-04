#!/usr/bin/env node
// CV2-16b1b §3.2–§3.4: thin launcher for the surface derive / screen / compare step (run by hand on the Mac).
// Usage: node tools/catalog-cv216/surfaces/prepare.mjs --selection <abs> --in <fetch root> --out <derive root> [--only <key>]
//        node tools/catalog-cv216/surfaces/prepare.mjs --compare <group> --selection <abs> --out <derive root> [--owner <key>]
// All logic lives in apps/worker/src/catalog-import/surface-derive.ts (unit-tested offline).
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
    join(worker, 'src/catalog-import/surface-derive-cli.ts'),
    ...process.argv.slice(2),
  ],
  { cwd: worker, stdio: 'inherit' },
);
child.on('error', (e) => {
  process.stderr.write(`prepare.mjs: ${e.message}\n`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
