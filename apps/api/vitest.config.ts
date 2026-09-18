import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    root: './',
    include: ['src/**/*.spec.ts'],
    environment: 'node',
  },
  plugins: [
    // Needed so NestJS decorators (emitDecoratorMetadata) work under Vitest.
    swc.vite({ module: { type: 'es6' } }),
  ],
});
