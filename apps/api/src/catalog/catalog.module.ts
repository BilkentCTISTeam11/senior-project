import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { VendorProductsController } from './vendor-products.controller';
import { VendorsPublicController } from './vendors-public.controller';

@Module({
  controllers: [CategoriesController, ProductsController, VendorsPublicController, VendorProductsController],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class CatalogModule {}
