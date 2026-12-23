import { describe, expect, it } from 'vitest';
import { emptyForm, formOf, parseAmount, readForm, webLink } from './externalProductForm';
import type { ExternalProduct } from './externalProducts.api';

const filled = { ...emptyForm, name: ' Kadife koltuk ', width: '210', depth: '95,5', height: '80' };

describe('external product form (PRO-V1-8)', () => {
  it('reads centimetres as metres and empty optional fields as null', () => {
    expect(readForm(filled)).toEqual({
      body: { name: 'Kadife koltuk', kind: 'GENERAL', anchor: 'FLOOR', width: 2.1, depth: 0.955, height: 0.8, price: null, supplierName: null, link: null },
      errors: {},
    });
  });

  it.each([
    ['45.999', 45999],
    ['1.250.000,5', 1250000.5],
    ['45999,90', 45999.9],
    ['45999.90', 45999.9],
    ['0', 0],
    ['0.500', null],
    ['1,234.50', null],
    ['12.34.56', null],
    ['12,345', null],
    ['-5', null],
    ['beş', null],
  ])('price %s → %s', (text, value) => expect(parseAmount(text)).toBe(value));

  it.each([
    ['1.000', 10],
    ['1000', 10],
    ['95.5', 0.955],
    ['210,25', 2.103],
    ['0.955', null], // metres typed by mistake
    ['1,000', null],
    ['1.250', null], // above the limit, not 1.25 cm
  ])('width %s cm → %s m', (text, value) => expect(readForm({ ...filled, width: text }).body?.width ?? null).toBe(value));

  it('names every field that cannot be saved', () => {
    const { body, errors } = readForm({ ...filled, name: ' ', width: '0', depth: '1001', height: '601', price: 'x', supplierName: 'a', link: 'javascript:alert(1)' });
    expect(body).toBeNull();
    expect(Object.keys(errors).sort()).toEqual(['depth', 'height', 'link', 'name', 'price', 'supplierName', 'width']);
  });

  it('a rug, a table and a chair are always on the floor', () => {
    expect(readForm({ ...filled, kind: 'RUG', anchor: 'WALL' }).body).toMatchObject({ kind: 'RUG', anchor: 'FLOOR' });
    expect(readForm({ ...filled, anchor: 'WALL' }).body).toMatchObject({ kind: 'GENERAL', anchor: 'WALL' });
  });

  it('adds https:// to a bare address and leaves a full one alone', () => {
    expect(readForm({ ...filled, link: 'magaza.example/koltuk' }).body).toMatchObject({ link: 'https://magaza.example/koltuk' });
    expect(readForm({ ...filled, link: 'http://magaza.example/' }).body).toMatchObject({ link: 'http://magaza.example/' });
  });

  it('only http and https addresses are ever rendered as links', () => {
    expect(webLink('https://magaza.example/x')).toBe('https://magaza.example/x');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'x', null]) expect(webLink(bad)).toBeNull();
  });

  it('a stored product fills the form with the same values', () => {
    const stored = { name: 'Lamba', kind: 'GENERAL', anchor: 'CEILING', width: 0.355, depth: 0.29, height: 0.07, price: 1250.5, supplierName: 'Işık Evi', link: 'https://isik.example/' } as ExternalProduct;
    const form = formOf(stored);
    expect(form).toMatchObject({ width: '35,5', depth: '29', height: '7', price: '1250,5' });
    expect(readForm(form).body).toEqual(stored);
  });
});
