import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'keyif:isPublic';

/** Marks a route as reachable without a bearer token (guest access, FR-ACC-07). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
