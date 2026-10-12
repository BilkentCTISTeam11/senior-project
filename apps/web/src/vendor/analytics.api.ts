import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

export type AnalyticsDays = 7 | 30 | 90;

export interface Metric {
  value: number;
  /** Percent change against the previous period; null when there was nothing to compare with. */
  delta: number | null;
}

export interface TrendPoint {
  start: string;
  views: number;
  favourites: number;
  placements: number;
  inquiries: number;
}

export interface ProductStats {
  id: string;
  name: string;
  views: number;
  favourites: number;
  placements: number;
  inquiries: number;
}

interface Range {
  from: string;
  to: string;
  days: AnalyticsDays;
  bucket: 'day' | 'week';
}

export interface AnalyticsOverview {
  range: Range;
  products: { id: string; name: string }[];
  metrics: {
    views: Metric;
    inquiries: Metric;
    favourites: Metric;
    conversion: { value: number | null; delta: number | null };
  };
  trend: TrendPoint[];
  topProducts: ProductStats[];
  funnel: { key: 'views' | 'favourites' | 'placements' | 'inquiries'; count: number }[];
}

export interface PerformanceOverview {
  range: Range;
  products: { id: string; name: string }[];
  metrics: {
    views: Metric;
    placements: Metric;
    openInquiries: number;
    rating: { value: number | null; delta: number | null };
  };
  trend: TrendPoint[];
  funnel: { key: 'views' | 'placements' | 'inquiries' | 'replied'; count: number }[];
  topPlaced: ProductStats[];
}

const queryString = (days: AnalyticsDays, productId: string, bucket?: 'day' | 'week') => {
  const params = new URLSearchParams({ days: String(days) });
  if (productId) params.set('productId', productId);
  if (bucket) params.set('bucket', bucket);
  return params.toString();
};

export const useAnalytics = (days: AnalyticsDays, productId: string, bucket?: 'day' | 'week') =>
  useQuery({
    queryKey: ['vendor', 'analytics', 'overview', days, productId, bucket],
    queryFn: () =>
      api<AnalyticsOverview>(`/vendor/analytics?${queryString(days, productId, bucket)}`),
  });

export const usePerformance = (days: AnalyticsDays, productId: string) =>
  useQuery({
    queryKey: ['vendor', 'analytics', 'performance', days, productId],
    queryFn: () =>
      api<PerformanceOverview>(`/vendor/analytics/performance?${queryString(days, productId)}`),
  });
