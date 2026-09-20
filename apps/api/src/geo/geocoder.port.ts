export interface GeocodeResult {
  latitude: number;
  longitude: number;
  /** Provider's formatted address, for logging/debugging only. */
  label?: string;
}

/** City/district only — never a street-level address (the client only asked for its region). */
export interface ReverseGeocodeResult {
  city: string | null;
  district: string | null;
}

/**
 * Address → coordinates (FR-VND-03). Vendor addresses are geocoded ONCE and stored;
 * the provider (MapTiler) sits behind this port so it can be swapped.
 */
export abstract class GeocoderPort {
  abstract geocode(query: { address: string; city: string; district?: string }): Promise<GeocodeResult | null>;
  /** Coordinates → city/district, for the header's "detect my region" location picker. */
  abstract reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocodeResult | null>;
}
