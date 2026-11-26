import { describe, expect, it } from 'vitest';
import { stripIds } from './ChatText';

const id = '3877285d-4eaf-5955-a98c-f72c5fb48905';
describe('stripIds', () => {
  it('removes product ids in the shapes a model writes, keeping the sentence intact', () => {
    expect(stripIds(`Hillsboro berjer (13.150 TL, UUID: ${id}) veya diğeri`)).toBe('Hillsboro berjer (13.150 TL) veya diğeri');
    expect(stripIds(`Hillsboro berjer (UUID: ${id}) güzel`)).toBe('Hillsboro berjer güzel');
    expect(stripIds(`Hillsboro berjer (${id})`)).toBe('Hillsboro berjer');
    expect(stripIds(`Ürün kodu: ID ${id}.`)).toBe('Ürün kodu:.');
    expect(stripIds('fiyatı 7.700 TL')).toBe('fiyatı 7.700 TL');
  });
});
