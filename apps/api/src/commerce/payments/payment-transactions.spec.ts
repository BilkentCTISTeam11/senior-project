import { expect, it } from 'vitest';
import { isCommerceSerializationConflict } from './payment-transactions';

it.each([['40001', true], ['40P01', true], ['23505', false]])(
  'classifies an unwrapped pg adapter commit error with SQLSTATE %s',
  (originalCode, retry) => {
    const error = new Error('Adapter commit error', { cause: { originalCode } });
    error.name = 'DriverAdapterError';
    expect(isCommerceSerializationConflict(error)).toBe(retry);
  },
);
