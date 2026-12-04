import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
import base from '../../vitest.config';
export default defineConfig({ ...base, resolve: { alias: { '@keyif/scene-engine': resolve(__dirname, '../../../../packages/scene-engine/src/index.ts') } }, test: { ...base.test, include: ['test/placement-bench/*.spec.ts', 'test/placement-bench/renoda-bench/*.spec.ts'], testTimeout: 30000 } });
