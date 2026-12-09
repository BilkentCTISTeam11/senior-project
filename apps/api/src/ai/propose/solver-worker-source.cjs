// Register the CommonJS loader inside the worker before Node resolves the TypeScript entry.
require('tsx/cjs');
require('./solver-worker.ts');
