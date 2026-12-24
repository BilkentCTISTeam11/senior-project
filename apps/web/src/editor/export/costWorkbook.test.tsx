// @vitest-environment jsdom
/** Task 74: the Excel list of one room, from the builder and from the cost sheet's button. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import i18n from '../../i18n';
import { unzipStored } from '../../lib/xlsx.testkit';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { CostSheet } from '../sheets/CostSheet';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from '../three/cabinetTestKit';
import { buildRoomCostXlsx, type RoomCostList } from './costWorkbook';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line = (itemId: string) => ({ itemId, productId: 'p', name: 'Sandalye İç', variantName: 'Gri & <mavi>', unitPrice: 1250.25, vendorId: 'v' });
export const sampleList: RoomCostList = {
  cost: {
    currency: 'TRY', lines: [line('a'), line('b')], configuredLines: [], itemCount: 2, unpriced: ['gone'], total: 2700.5,
    vendors: [{ vendorId: 'v', vendorSlug: 'v', companyName: 'Çağdaş Mobilya', itemCount: 2, subtotal: 2700.5 }],
    surfaceLines: [{ target: 'WALL', wallIndexes: [0, 1], productId: 's', name: '=Boya', variantName: null, area: 20, quantity: 2.5, unit: 'LITRE', unitPrice: 80, total: 200, vendorId: 'v' }],
    external: { lines: [{ productId: 'x', name: null, quantity: 1, unitPrice: null, total: null }], subtotal: 0, unpricedCount: 1 },
  } as CostSummary,
  configured: [{ itemId: 'c', productId: 't', name: 'Dolap ığ', lineId: 'l', moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.58, templateRev: 1 }],
  runParts: [{ name: 'Tezgâh', finish: 'Meşe', lengthM: 4.12, extras: ['1 ek'] }],
  estimates: [{ title: 'Mutfak (tahmini)', rows: [{ label: 'Alt dolap', amount: 9000 }], low: 8000, high: 10000 }],
};

const strings = (xml: string) => [...xml.matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]);
const rows = (xml: string) => [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((m) => [...m[1]!.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<v>|<is><t [^>]*>)([^<]*)/g)].map((c) => `${c[1]}=${c[2]}`));

describe('room cost Excel list (task 74)', () => {
  it('counts identical products, leaves unpriced cells empty and keeps estimates on their own sheet', async () => {
    const { t } = await testI18n('tr');
    const parts = unzipStored(buildRoomCostXlsx(sampleList, t));
    const main = rows(parts.get('xl/worksheets/sheet1.xml')!);
    expect(main[1]).toEqual(['A=Ürünler (satıcıya göre)', 'B=Sandalye İç', 'C=Gri &amp; &lt;mavi&gt;', 'D=Çağdaş Mobilya', 'F=2', 'G=adet', 'H=1250.25', 'I=2500.5']);
    expect(main[2]).toContain('E=Duvar 1, 2');
    expect(main[2]).toContain('F=2.5');
    expect(main.find((r) => r[1] === 'B=Dolap ığ')).toEqual(['A=Ölçüye özel (fiyat teklifle)', 'B=Dolap ığ', 'E=60 × 72 × 58 cm', 'F=1', 'G=adet']);
    expect(main.find((r) => r[1] === 'B=Tezgâh')).toContain('F=4.12');
    expect(main.find((r) => r[1] === 'B=Platform dışı ürün')).toEqual(['A=Platform dışı ürünler', 'B=Platform dışı ürün', 'D=Platform dışı', 'E=Fiyat girilmedi', 'F=1', 'G=adet']);
    expect(main.find((r) => r[0] === 'A=Genel toplam')).toEqual(['A=Genel toplam', 'I=2700.5']);
    expect(parts.get('xl/worksheets/sheet1.xml')).not.toContain('9000');
    expect(strings(parts.get('xl/workbook.xml')!)).toEqual([]);
    expect(parts.get('xl/workbook.xml')).toContain('name="Tahminler (toplam dışı)"');
    expect(rows(parts.get('xl/worksheets/sheet2.xml')!)[1]).toEqual(['A=Mutfak (tahmini)', 'B=Alt dolap', 'C=9000']);
  });

  it('downloads the sheet as shown, with the kitchen estimate labelled and outside the total', async () => {
    await i18n.changeLanguage('tr');
    useEditorStore.getState().load({
      designId: 'd', roomId: 'perf-room', name: 'Mutfak Şık', version: 1, room: PERF_RUNS_ROOM, scene: perfRunsScene(),
      products: lineProducts(), templates: lineCatalog(), customFurnitureEnabled: true,
    });
    let blob: Blob | undefined;
    let name = '';
    URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), 'blob:x'));
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="cost-excel"]')!.click());
    expect(name).toBe('mutfak-sik-maliyet.xlsx');
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(blob!);
    });
    const parts = unzipStored(new Uint8Array(bytes));
    const main = parts.get('xl/worksheets/sheet1.xml')!;
    expect(strings(main)).toEqual(expect.arrayContaining(['Tezgâh', 'Meşe laminat', 'Baza', 'Korniş']));
    expect(rows(main).find((r) => r[0] === 'A=Genel toplam')).toEqual(['A=Genel toplam', 'I=0']);
    const estimates = strings(parts.get('xl/worksheets/sheet2.xml')!);
    expect(estimates).toEqual(expect.arrayContaining(['Tahmini aralık', 'Tahminidir ve bağlayıcı değildir; KDV dahildir, genel toplama girmez.']));
    // Every estimate row of the sheet is in the list.
    for (const row of host.querySelectorAll('[data-testid="cost-estimate-line"] > span:first-child')) expect(estimates).toContain(row.textContent);
    act(() => root.unmount());
    host.remove();
  });
});
