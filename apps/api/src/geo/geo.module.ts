import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { GeoController } from './geo.controller';
import { type GeocodeResult, GeocoderPort, type ReverseGeocodeResult } from './geocoder.port';

interface MapTilerFeature {
  id?: string;
  place_type?: string[];
  text?: string;
  context?: { id: string; text: string }[];
}

/** Picks the first feature (or context entry) whose id/place_type starts with one of `prefixes`. */
function findByType(feature: MapTilerFeature, prefixes: string[]): string | null {
  const entries: { id: string; text: string | undefined }[] = [
    { id: (feature.place_type?.[0] ?? '') + '.', text: feature.text },
    ...(feature.context ?? []),
  ];
  for (const prefix of prefixes) {
    const hit = entries.find((e) => e.id.startsWith(`${prefix}.`) || e.id.startsWith(`${prefix}s.`));
    if (hit?.text) return hit.text;
  }
  return null;
}

@Injectable()
class MapTilerGeocoder extends GeocoderPort {
  private readonly log = new Logger('Geocoder');
  constructor(private readonly apiKey: string) {
    super();
  }

  async geocode(q: { address: string; city: string; district?: string }): Promise<GeocodeResult | null> {
    const text = [q.address, q.district, q.city, 'Türkiye'].filter(Boolean).join(', ');
    const url = `https://api.maptiler.com/geocoding/${encodeURIComponent(text)}.json?key=${this.apiKey}&country=tr&limit=1&language=tr`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        this.log.warn({ status: res.status }, 'geocoding request failed');
        return null;
      }
      const data = (await res.json()) as {
        features?: { center?: [number, number]; place_name?: string }[];
      };
      const f = data.features?.[0];
      if (!f?.center) return null;
      return { longitude: f.center[0], latitude: f.center[1], label: f.place_name };
    } catch (err) {
      this.log.warn({ err }, 'geocoding error');
      return null;
    }
  }

  /** City/district only (FR-MAP-04-ish): the browser's coarse geolocation resolves to a region, never a street address. */
  async reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocodeResult | null> {
    const url = `https://api.maptiler.com/geocoding/${longitude},${latitude}.json?key=${this.apiKey}&language=tr`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        this.log.warn({ status: res.status }, 'reverse geocoding request failed');
        return null;
      }
      const data = (await res.json()) as { features?: MapTilerFeature[] };
      const feature = data.features?.[0];
      if (!feature) return null;
      const city = findByType(feature, ['region']);
      const district = findByType(feature, ['municipality', 'county', 'subregion', 'locality']);
      return { city, district };
    } catch (err) {
      this.log.warn({ err }, 'reverse geocoding error');
      return null;
    }
  }
}

/** Dev/test fallback: no coordinates — locations still save, map shows them once geocoded later. */
@Injectable()
class NullGeocoder extends GeocoderPort {
  async geocode(): Promise<GeocodeResult | null> {
    return null;
  }
  async reverseGeocode(): Promise<ReverseGeocodeResult | null> {
    return null;
  }
}

@Global()
@Module({
  controllers: [GeoController],
  providers: [
    {
      provide: GeocoderPort,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): GeocoderPort => {
        const key = config.get('MAPTILER_API_KEY');
        return key && !config.isTest ? new MapTilerGeocoder(key) : new NullGeocoder();
      },
    },
  ],
  exports: [GeocoderPort],
})
export class GeoModule {}
