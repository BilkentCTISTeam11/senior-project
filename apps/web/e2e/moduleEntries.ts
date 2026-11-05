import { type Page } from '@playwright/test';

/**
 * Some editor specs reach the running app's modules through `performance.getEntriesByType('resource')`. Chromium keeps
 * 250 resource-timing entries by default and a Vite dev page loads more modules than that, so a late module (the editor
 * store, R3F) can be missing and the dynamic import gets `undefined` (CV3-02b review 2). Keep them all.
 */
export const keepModuleEntries = ({ page }: { page: Page }) =>
  page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
