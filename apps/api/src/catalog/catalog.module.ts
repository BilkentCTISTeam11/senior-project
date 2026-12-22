import { ProxyMeshesController } from './proxy-meshes.controller';
import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller';
import { CreditsController } from './credits.controller';
import { CreditsService } from './credits.service';
import { FavoritesController } from './favorites.controller';
import { FavoritesService } from './favorites.service';
import { HomeController } from './home.controller';
import { HomeService } from './home.service';
import { LightProfilesController } from './light-profiles.controller';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { VendorLightIesController } from './vendor-light-ies.controller';
import { VendorSurfaceTexturesController } from './vendor-surface-textures.controller';
import { VendorProductsController } from './vendor-products.controller';
import { VendorsPublicController } from './vendors-public.controller';
import { SeoController } from './seo.controller';
import { SeoPagesController } from './seo-pages.controller';

@Module({
  controllers: [
    CategoriesController,
    LightProfilesController,
    ProxyMeshesController,
    ProductsController,
    CreditsController,
    VendorsPublicController,
    VendorProductsController,
    VendorSurfaceTexturesController,
    VendorLightIesController,
    FavoritesController,
    HomeController,
    SeoController,
    SeoPagesController,
  ],
  providers: [ProductsService, CreditsService, FavoritesService, HomeService],
  exports: [ProductsService, HomeService],
})
export class CatalogModule {}
