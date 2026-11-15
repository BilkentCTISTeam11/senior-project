// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testI18n } from '../../../test-i18n';
import { ClosedSideNote } from './ClosedSideNote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const show = (props: Parameters<typeof ClosedSideNote>[0]) => act(async () => root.render(<I18nextProvider i18n={i18n}><ClosedSideNote {...props} /></I18nextProvider>));
const lines = () => [...host.querySelectorAll('p')].map((p) => p.textContent);
const flag = (over: Record<string, unknown> = {}) => ({ closedSide: { suspected: true, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'NO_SCAN_PASS', advice: [], ...over } });
const facts = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 84, scanPasses: 1, completedScanPasses: 0 };

describe('ClosedSideNote (OC-07 07e, admin model detail)', () => {
  it('the flag: its code, the phone\'s basis, and the capture facts of the root scan', async () => {
    await show({ repairReview: flag(), captureFacts: facts, rootScan: true });
    expect(lines()).toEqual([
      'CLOSED_SIDE_SUSPECTED · The phone reported no completed scan pass.',
      'Capture facts · pass completed: no · shots: 84 · passes begun: 1',
    ]);
  });
  it('the file\'s basis names the side as the renders do; both bases are given when both hold', async () => {
    await show({ repairReview: flag({ basis: ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'], side: 'back' }), captureFacts: null, rootScan: true });
    expect(lines()).toEqual([
      `CLOSED_SIDE_SUSPECTED · The phone reported no completed scan pass. The file shows a closed, coarse, plain side. In the renders it is called ${i18n.t('captureReview.view.back')}.`,
      'Capture facts · pass completed: unknown',
    ]);
  });
  it('no flag line when not suspected, or for a record of another shape; no facts line for a repaired version', async () => {
    await show({ repairReview: flag({ suspected: false, code: null, basis: [] }), captureFacts: { ...facts, userCompletedScanPass: true, completedScanPasses: 1 }, rootScan: true });
    expect(lines()).toEqual(['Capture facts · pass completed: yes · shots: 84 · passes begun: 1']);
    await show({ repairReview: flag({ code: 'SOMETHING' }), captureFacts: null, rootScan: false });
    expect(host.querySelector('[data-testid="closed-side-note"]')).toBeNull();
    await show({ repairReview: flag(), captureFacts: facts, rootScan: false });
    expect(lines()).toEqual(['CLOSED_SIDE_SUSPECTED · The phone reported no completed scan pass.']);
  });
  it('facts of a shape this build does not know read as unknown', async () => {
    await show({ repairReview: undefined, captureFacts: { ...facts, schemaVersion: 2 }, rootScan: true });
    expect(lines()).toEqual(['Capture facts · pass completed: unknown']);
  });
});
