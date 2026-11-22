import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { RoomType } from '../generated/prisma/client';
import { CreateCategoryDto } from '../admin/admin-categories.controller';
import { ProductQueryDto } from './dto/product-query.dto';

// CV2-22 W0a: the five new RoomType values are accepted by the public `?roomType=` filter and by the admin category form
// (the DTO enums follow the Prisma enum), and they are exactly the values M1 adds after RETAIL.
const NEW = ['HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE'] as const;

describe('CV2-22 RoomType DTO validation', () => {
  it('Prisma knows 21 values; the five W0a ones follow RETAIL, then P3-2m adds ENTRANCE, TERRACE, GARDEN, in migration order', () => {
    const all = Object.values(RoomType);
    expect(all).toHaveLength(21);
    expect(all.slice(13, 18)).toEqual([...NEW]);
    expect(all.slice(18)).toEqual(['ENTRANCE', 'TERRACE', 'GARDEN']);
    expect(all[12]).toBe('RETAIL');
  });

  it.each(NEW)('GET /products?roomType=%s passes validation', async (roomType) => {
    const dto = plainToInstance(ProductQueryDto, { roomType }, { enableImplicitConversion: true });
    expect(await validate(dto)).toEqual([]);
  });

  it('an unknown room type is still refused', async () => {
    const dto = plainToInstance(
      ProductQueryDto,
      { roomType: 'SPACESHIP' },
      { enableImplicitConversion: true },
    );
    expect((await validate(dto)).map((e) => e.property)).toContain('roomType');
  });

  it('the admin category form accepts all five on create', async () => {
    const dto = plainToInstance(CreateCategoryDto, { name: 'Test', roomTypes: [...NEW] });
    expect(await validate(dto)).toEqual([]);
    const bad = plainToInstance(CreateCategoryDto, { name: 'Test', roomTypes: ['SPACESHIP'] });
    expect((await validate(bad)).map((e) => e.property)).toContain('roomTypes');
  });
});
