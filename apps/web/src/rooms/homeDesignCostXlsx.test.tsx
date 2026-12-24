// @vitest-environment jsdom
/** Task 74: the Excel list of a home design set carries the CSV's rows, money as numbers. */
import { describe, expect, it, vi } from 'vitest';
import { click, mount } from '../buildings/testkit';
import { unzipStored } from '../lib/xlsx.testkit';
import { testI18n } from '../test-i18n';
import { HomeDesignCostSheet } from './HomeDesignCostSheet';
import { buildCostXlsx } from './homeDesignCostXlsx';
import type { HomeDesignCost } from './homeDesigns.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cost: HomeDesignCost = {
  homeDesignId: 'h', currency: 'TRY', total: 20000.5, itemCount: 1, rooms: [{ roomId: 'r1', spaceId: 's', designId: 'd', itemCount: 1, total: 20000.5 }],
  vendors: [{ vendorId: 'v', vendorSlug: 'v', companyName: 'Şık & Özgün', itemCount: 1, subtotal: 20000.5 }],
  lines: [{ productId: 'p', name: '=Koltuk <ığ>', vendorId: 'v', unitPrice: 20000.5, quantity: 1, subtotal: 20000.5, roomIds: ['r1'] }],
  surfaceLines: [], configuredLines: [], runLines: [], unpriced: [],
};

describe('home design Excel list (task 74)', () => {
  it('writes names as typed, amounts as numbers and a bold total', async () => {
    const { t } = await testI18n('tr');
    const sheet = unzipStored(buildCostXlsx(cost, () => 'Salon İç', t, () => '')).get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('>=Koltuk &lt;ığ&gt;</t>');
    expect(sheet).toContain('>Şık &amp; Özgün</t>');
    expect(sheet).toContain('s="1"><v>20000.5</v>');
    expect(sheet).toContain('s="3"><v>20000.5</v>');
  });

  it('downloads it next to the CSV under the same name', async () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const view = await mount([{ path: '/', element: <HomeDesignCostSheet cost={cost} roomName={() => 'Salon'} csvName="ev-maliyet.csv" /> }], '/', 'tr');
    await click(view.element.querySelector('[data-testid="home-design-cost-excel"]'));
    expect(names).toEqual(['ev-maliyet.xlsx']);
    spy.mockRestore();
    view.done();
  });
});
