import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    root: './',
    // DB-backed tests belong in test/*.e2e.ts and run with the API e2e configuration.
    include: ['src/**/*.spec.ts', 'prisma/**/*.test.ts'],
    environment: 'node',
  },
  plugins: [
    // Needed so NestJS decorators (emitDecoratorMetadata) work under Vitest.
    swc.vite({ module: { type: 'es6' } }),
  ],
});
