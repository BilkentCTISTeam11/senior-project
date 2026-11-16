import type { PanelScope } from '../panel/model';

/** One path segment, no separators or dots: keeps `/embed/building/${id}` a valid `PanelScope` and `/homes/${id}` a real route (the id regex of the home 3D screen). */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isSafeId = (value: unknown): value is string => typeof value === 'string' && SAFE_ID.test(value);

export const buildingScope = (id: string): PanelScope => `/embed/building/${id}`;

/**
 * The page the building WebView loads. Dev-client builds append `?perf=1` (R3.7: the page's fps meter, continuous rendering and draw/triangle
 * overlay for the device gate); a release build never does. The scope (the trusted path) is the path without the query.
 */
export const buildingPagePath = (id: string, dev: boolean): string => `${buildingScope(id)}${dev ? '?perf=1' : ''}`;

/** The Rooms row appears only for a non-empty array: anything else (error, wrong shape, none) shows nothing. */
export const hasBuildings = (data: unknown): data is unknown[] => Array.isArray(data) && data.length > 0;
