import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CreateHomeDesignDto, RenameHomeDesignDto } from './home-design.dto';

/** The global pipe of `main.ts`. */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
type Ctor = new () => object;
const run = (metatype: Ctor, value: unknown) => pipe.transform(value, { type: 'body', metatype });
const bad = async (metatype: Ctor, value: unknown) => run(metatype, value).then(() => false, (e: unknown) => e instanceof BadRequestException);

describe('home design DTOs', () => {
  it('create: a name of 1..80 characters, adopt optional and LATEST or NONE only', async () => {
    expect(await run(CreateHomeDesignDto, { name: 'Yaz' })).toMatchObject({ name: 'Yaz' });
    expect(await run(CreateHomeDesignDto, { name: 'Yaz', adopt: 'LATEST' })).toMatchObject({ adopt: 'LATEST' });
    expect(await run(CreateHomeDesignDto, { name: 'x'.repeat(80), adopt: 'NONE' })).toBeDefined();
    for (const value of [{}, { name: '' }, { name: 'x'.repeat(81) }, { name: 5 }, { name: null }, { name: 'a', adopt: 'ALL' }, { name: 'a', adopt: null }, { name: 'a', adopt: true }, { name: 'a', extra: 1 }])
      expect(await bad(CreateHomeDesignDto, value), JSON.stringify(value)).toBe(true);
  });

  it('rename: a name of 1..80 characters and nothing else', async () => {
    expect(await run(RenameHomeDesignDto, { name: 'Kış' })).toMatchObject({ name: 'Kış' });
    for (const value of [{}, { name: '' }, { name: 'x'.repeat(81) }, { name: 1 }, { name: 'a', adopt: 'NONE' }]) expect(await bad(RenameHomeDesignDto, value), JSON.stringify(value)).toBe(true);
  });
});
