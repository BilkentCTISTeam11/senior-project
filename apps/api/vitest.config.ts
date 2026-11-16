import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// CI sets PERF_BUDGET_SCALE (e.g. 5) because the self-hosted runner is shared and slow; unset it is 1 and nothing changes.
const scale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(scale) && scale >= 1 ? scale : 1;

export default defineConfig({
  test: {
    globals: false,
    root: './',
    // DB-backed tests belong in test/*.e2e.ts and run with the API e2e configuration.
    include: ['src/**/*.spec.ts', 'prisma/**/*.test.ts'],
    environment: 'node',
    // The AI pipeline specs run the layout solver inline: 0.1-1.6 s on a laptop, over the 5 s default on a shared CI runner.
    testTimeout: 30_000 * PERF_BUDGET_SCALE,
  },
  plugins: [
    // Needed so NestJS decorators (emitDecoratorMetadata) work under Vitest.
    swc.vite({ module: { type: 'es6' } }),
  ],
});
