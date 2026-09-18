import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { type GeocodeResult, GeocoderPort } from './geocoder.port';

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
}

/** Dev/test fallback: no coordinates — locations still save, map shows them once geocoded later. */
@Injectable()
class NullGeocoder extends GeocoderPort {
  async geocode(): Promise<GeocodeResult | null> {
    return null;
  }
}

@Global()
@Module({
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
