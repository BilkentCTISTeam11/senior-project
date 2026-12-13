import { expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { splitValidation } from './fieldErrors';

const failed = (details: unknown) => new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'Some fields are invalid.', details });

it('splits class-validator messages per field, nested names included, and keeps the rest', () => {
  const split = splitValidation(failed([
    'bbNo must be shorter than or equal to 30 characters',
    'deedGrossArea must not be greater than 1000000',
    'deedGrossArea must be a number conforming to the specified constraints',
    'placement.bx must not be less than -100000',
    'property foo should not exist',
  ]), { bbNo: 'bbNo', deedGrossArea: 'deedGrossArea', 'placement.bx': 'bx' });
  expect(split).toEqual({
    fields: {
      bbNo: 'bbNo must be shorter than or equal to 30 characters',
      deedGrossArea: 'deedGrossArea must not be greater than 1000000. deedGrossArea must be a number conforming to the specified constraints',
      bx: 'placement.bx must not be less than -100000',
    },
    rest: ['property foo should not exist'],
  });
});

it('is null for anything that is not a 400 VALIDATION_FAILED with a message list', () => {
  expect(splitValidation(new Error('x'), {})).toBeNull();
  expect(splitValidation(new ApiError({ statusCode: 409, code: 'UNIT_CHANGED', message: 'x' }), {})).toBeNull();
  expect(splitValidation(failed('nope'), {})).toBeNull();
  expect(splitValidation(failed([]), {})).toBeNull();
});
