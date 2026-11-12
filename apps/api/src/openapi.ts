import { VersioningType, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function configureRouting(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
}

export function buildOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Renoda API')
    .setDescription(
      'Multi-Vendor 3D Room Design and Furniture Commerce Platform — shared, versioned API contract (NFR-MNT-07).',
    )
    .setVersion('1.0.0')
    .setOpenAPIVersion('3.1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // Nest copies the first property's description onto a shared enum component; the OpeningKind component gets a
  // neutral text, the keep rule stays on the `OpeningInputDto.kind` property.
  const openingKind = document.components?.schemas?.OpeningKind;
  if (openingKind && !('$ref' in openingKind)) {
    openingKind.description = 'Finer opening kind (P3-2f); refines the opening type and must be allowed for it.';
  }
  return document;
}
