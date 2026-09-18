export interface GeocodeResult {
  latitude: number;
  longitude: number;
  /** Provider's formatted address, for logging/debugging only. */
  label?: string;
}

/**
 * Address → coordinates (FR-VND-03). Vendor addresses are geocoded ONCE and stored;
 * the provider (MapTiler) sits behind this port so it can be swapped.
 */
export abstract class GeocoderPort {
  abstract geocode(query: { address: string; city: string; district?: string }): Promise<GeocodeResult | null>;
}
