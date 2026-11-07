import { defineConfig } from 'vitest/config';

// The layout solver tests (no-loss retries, use zones) take 1.5 to 5.5 s on a laptop and 2 to 3 times that on a shared CI runner,
// so the 5 s default timed them out there. Tests that set their own timeout keep it.
export default defineConfig({ test: { testTimeout: 30_000 } });
