import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    root: './',
    // DB-backed tests belong in test/*.e2e.ts and run with the API e2e configuration.
    include: ['src/**/*.spec.ts', 'prisma/**/*.test.ts'],
    environment: 'node',
    // The AI pipeline specs run the layout solver inline: 0.1-1.6 s on a laptop, over the 5 s default on a shared CI runner.
    testTimeout: 30_000,
  },
  plugins: [
    // Needed so NestJS decorators (emitDecoratorMetadata) work under Vitest.
    swc.vite({ module: { type: 'es6' } }),
  ],
});
