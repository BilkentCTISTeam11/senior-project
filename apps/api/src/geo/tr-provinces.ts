export interface ProvinceCentre {
  name: string;
  latitude: number;
  longitude: number;
}

/** Province capitals, used only as a coarse offline reverse-geocoding fallback. */
export const TURKISH_PROVINCE_CENTRES: readonly ProvinceCentre[] = [
  { name: 'Adana', latitude: 37.0, longitude: 35.3213 },
  { name: 'Adıyaman', latitude: 37.7648, longitude: 38.2786 },
  { name: 'Afyonkarahisar', latitude: 38.7507, longitude: 30.5567 },
  { name: 'Ağrı', latitude: 39.7191, longitude: 43.0503 },
  { name: 'Amasya', latitude: 40.6499, longitude: 35.8353 },
  { name: 'Ankara', latitude: 39.9334, longitude: 32.8597 },
  { name: 'Antalya', latitude: 36.8969, longitude: 30.7133 },
  { name: 'Artvin', latitude: 41.1828, longitude: 41.8183 },
  { name: 'Aydın', latitude: 37.856, longitude: 27.8416 },
  { name: 'Balıkesir', latitude: 39.6484, longitude: 27.8826 },
  { name: 'Bilecik', latitude: 40.0567, longitude: 30.0665 },
  { name: 'Bingöl', latitude: 38.8853, longitude: 40.4983 },
  { name: 'Bitlis', latitude: 38.4006, longitude: 42.1095 },
  { name: 'Bolu', latitude: 40.7395, longitude: 31.6116 },
  { name: 'Burdur', latitude: 37.7203, longitude: 30.2908 },
  { name: 'Bursa', latitude: 40.195, longitude: 29.0608 },
  { name: 'Çanakkale', latitude: 40.1553, longitude: 26.4142 },
  { name: 'Çankırı', latitude: 40.6013, longitude: 33.6134 },
  { name: 'Çorum', latitude: 40.5506, longitude: 34.9556 },
  { name: 'Denizli', latitude: 37.7765, longitude: 29.0864 },
  { name: 'Diyarbakır', latitude: 37.9144, longitude: 40.2306 },
  { name: 'Edirne', latitude: 41.6818, longitude: 26.5623 },
  { name: 'Elazığ', latitude: 38.681, longitude: 39.2264 },
  { name: 'Erzincan', latitude: 39.75, longitude: 39.5 },
  { name: 'Erzurum', latitude: 39.9043, longitude: 41.2679 },
  { name: 'Eskişehir', latitude: 39.7767, longitude: 30.5206 },
  { name: 'Gaziantep', latitude: 37.0662, longitude: 37.3833 },
  { name: 'Giresun', latitude: 40.9128, longitude: 38.3895 },
  { name: 'Gümüşhane', latitude: 40.4603, longitude: 39.4814 },
  { name: 'Hakkari', latitude: 37.5744, longitude: 43.7408 },
  { name: 'Hatay', latitude: 36.2023, longitude: 36.1613 },
  { name: 'Isparta', latitude: 37.7648, longitude: 30.5566 },
  { name: 'Mersin', latitude: 36.8121, longitude: 34.6415 },
  { name: 'İstanbul', latitude: 41.0082, longitude: 28.9784 },
  { name: 'İzmir', latitude: 38.4237, longitude: 27.1428 },
  { name: 'Kars', latitude: 40.6013, longitude: 43.0975 },
  { name: 'Kastamonu', latitude: 41.3887, longitude: 33.7827 },
  { name: 'Kayseri', latitude: 38.7312, longitude: 35.4787 },
  { name: 'Kırklareli', latitude: 41.7333, longitude: 27.2167 },
  { name: 'Kırşehir', latitude: 39.1425, longitude: 34.1709 },
  { name: 'Kocaeli', latitude: 40.7654, longitude: 29.9408 },
  { name: 'Konya', latitude: 37.8746, longitude: 32.4932 },
  { name: 'Kütahya', latitude: 39.4167, longitude: 29.9833 },
  { name: 'Malatya', latitude: 38.3552, longitude: 38.3095 },
  { name: 'Manisa', latitude: 38.6191, longitude: 27.4289 },
  { name: 'Kahramanmaraş', latitude: 37.5753, longitude: 36.9228 },
  { name: 'Mardin', latitude: 37.3212, longitude: 40.7245 },
  { name: 'Muğla', latitude: 37.2153, longitude: 28.3636 },
  { name: 'Muş', latitude: 38.9462, longitude: 41.7539 },
  { name: 'Nevşehir', latitude: 38.6244, longitude: 34.7239 },
  { name: 'Niğde', latitude: 37.9667, longitude: 34.6833 },
  { name: 'Ordu', latitude: 40.9839, longitude: 37.8764 },
  { name: 'Rize', latitude: 41.0201, longitude: 40.5234 },
  { name: 'Sakarya', latitude: 40.7731, longitude: 30.3948 },
  { name: 'Samsun', latitude: 41.2867, longitude: 36.33 },
  { name: 'Siirt', latitude: 37.9333, longitude: 41.95 },
  { name: 'Sinop', latitude: 42.0231, longitude: 35.1531 },
  { name: 'Sivas', latitude: 39.7477, longitude: 37.0179 },
  { name: 'Tekirdağ', latitude: 40.978, longitude: 27.511 },
  { name: 'Tokat', latitude: 40.3167, longitude: 36.55 },
  { name: 'Trabzon', latitude: 41.0015, longitude: 39.7178 },
  { name: 'Tunceli', latitude: 39.1079, longitude: 39.5401 },
  { name: 'Şanlıurfa', latitude: 37.1674, longitude: 38.7955 },
  { name: 'Uşak', latitude: 38.6823, longitude: 29.4082 },
  { name: 'Van', latitude: 38.4891, longitude: 43.4089 },
  { name: 'Yozgat', latitude: 39.8181, longitude: 34.8147 },
  { name: 'Zonguldak', latitude: 41.4564, longitude: 31.7987 },
  { name: 'Aksaray', latitude: 38.3687, longitude: 34.037 },
  { name: 'Bayburt', latitude: 40.2552, longitude: 40.2249 },
  { name: 'Karaman', latitude: 37.1759, longitude: 33.2287 },
  { name: 'Kırıkkale', latitude: 39.8468, longitude: 33.5153 },
  { name: 'Batman', latitude: 37.8812, longitude: 41.1351 },
  { name: 'Şırnak', latitude: 37.4187, longitude: 42.4918 },
  { name: 'Bartın', latitude: 41.6344, longitude: 32.3375 },
  { name: 'Ardahan', latitude: 41.1105, longitude: 42.7022 },
  { name: 'Iğdır', latitude: 39.888, longitude: 44.0048 },
  { name: 'Yalova', latitude: 40.65, longitude: 29.2667 },
  { name: 'Karabük', latitude: 41.2061, longitude: 32.6204 },
  { name: 'Kilis', latitude: 36.7184, longitude: 37.1212 },
  { name: 'Osmaniye', latitude: 37.0742, longitude: 36.2478 },
  { name: 'Düzce', latitude: 40.8438, longitude: 31.1565 },
];

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

function distanceKm(latitude: number, longitude: number, centre: ProvinceCentre): number {
  const earthRadiusKm = 6371;
  const latitudeDelta = toRadians(centre.latitude - latitude);
  const longitudeDelta = toRadians(centre.longitude - longitude);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(latitude)) *
      Math.cos(toRadians(centre.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Returns the nearest province capital when the coordinate is plausibly inside Türkiye. */
export function nearestTurkishProvince(
  latitude: number,
  longitude: number,
  maxDistanceKm = 150,
): string | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  let nearest: ProvinceCentre | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const province of TURKISH_PROVINCE_CENTRES) {
    const distance = distanceKm(latitude, longitude, province);
    if (distance < nearestDistance) {
      nearest = province;
      nearestDistance = distance;
    }
  }
  return nearest && nearestDistance <= maxDistanceKm ? nearest.name : null;
}
