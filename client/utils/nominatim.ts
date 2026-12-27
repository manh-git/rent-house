// Tìm địa chỉ (geocoding) cho ô nhập địa chỉ.
// Photon (photon.komoot.io) là nguồn CHÍNH vì dùng chung dữ liệu OpenStreetMap,
// hỗ trợ CORS và truy cập được ở VN; Nominatim chỉ là nguồn DỰ PHÒNG vì
// *.openstreetmap.org bị chặn DNS ở nhiều mạng VN (ERR_NAME_NOT_RESOLVED).

export interface NominatimResult {
  place_id: string;
  display_name: string;
  /** Tên + số nhà + đường (không gồm phường/quận/tỉnh) — dùng làm địa chỉ chi tiết */
  address_line?: string;
  lat: string;
  lon: string;
  address: {
    quarter?: string;
    suburb?: string;
    city_district?: string;
    city?: string;
    county?: string;
    state?: string;
  };
}

/** Hộp bao Việt Nam: minLon,minLat,maxLon,maxLat */
const VN_BBOX = '102.14,8.18,109.47,23.39';
const PHOTON_BASE = 'https://photon.komoot.io';
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';
const REQUEST_TIMEOUT_MS = 8000;

interface PhotonProperties {
  osm_id?: number;
  osm_type?: string;
  name?: string;
  housenumber?: string;
  street?: string;
  locality?: string;
  suburb?: string;
  district?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  countrycode?: string;
}

interface PhotonFeature {
  properties?: PhotonProperties;
  geometry?: { coordinates?: [number, number] };
}

const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
};

/** Chỉ tên địa điểm + số nhà + đường (bỏ phường/quận/tỉnh để tránh lặp với ward_name). */
const buildAddressLine = (p: PhotonProperties): string => {
  const streetLine = [p.housenumber, p.street]
    .map(s => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');

  return [p.name, streetLine]
    .map(s => (s ?? '').trim())
    .filter(Boolean)
    .filter((s, i, arr) => arr.indexOf(s) === i)
    .join(', ');
};

/** Ghép các thành phần địa chỉ thành một dòng dễ đọc (thay cho display_name của Nominatim). */
const buildDisplayName = (p: PhotonProperties): string => {
  const parts: string[] = [];
  const push = (value?: string) => {
    const s = (value ?? '').trim();
    if (s && !parts.includes(s)) parts.push(s);
  };

  const streetLine = [p.housenumber, p.street]
    .map(s => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');

  push(p.name);
  push(streetLine);
  push(p.locality);
  push(p.suburb);
  push(p.district);
  push(p.city);
  push(p.state);

  return parts.join(', ');
};

const fromPhoton = (feature: PhotonFeature): NominatimResult | null => {
  const coords = feature.geometry?.coordinates;
  if (!coords || coords.length < 2) return null;

  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const p = feature.properties ?? {};
  const fallbackName = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

  return {
    place_id: `${p.osm_type ?? 'X'}${p.osm_id ?? fallbackName}`,
    display_name: buildDisplayName(p) || fallbackName,
    address_line: buildAddressLine(p) || buildDisplayName(p) || fallbackName,
    lat: String(lat),
    lon: String(lon),
    address: {
      // Photon gọi cấp phường/xã là `locality`
      ...(p.locality ? { quarter: p.locality } : {}),
      ...(p.suburb ? { suburb: p.suburb } : {}),
      ...(p.district ? { city_district: p.district } : {}),
      ...(p.city ? { city: p.city } : {}),
      ...(p.county ? { county: p.county } : {}),
      ...(p.state ? { state: p.state } : {}),
    },
  };
};

const dedupe = (results: NominatimResult[]): NominatimResult[] => {
  const seen = new Set<string>();
  return results.filter(r => {
    if (seen.has(r.place_id)) return false;
    seen.add(r.place_id);
    return true;
  });
};

const normalizeKey = (query: string) => query.trim().toLowerCase().replace(/\s+/g, ' ');

// Photon chấm điểm theo độ giống chuỗi nên các từ mở đầu như "số", "phòng trọ"
// làm lệch kết quả (khớp "Văn Phòng...", "... Cơ sở 1"). Bỏ chúng trước khi tìm.
const NOISE_PREFIX = /^(?:địa chỉ|cho thuê|phòng trọ|nhà trọ|nhà số|số nhà|số|tìm)\s+/iu;

const normalizeQuery = (raw: string): string => {
  let q = raw.trim().replace(/\s+/g, ' ');
  let prev = '';
  while (q !== prev) {
    prev = q;
    q = q.replace(NOISE_PREFIX, '');
  }
  // Không cắt đến mức còn quá ít ký tự
  return q.trim().length >= 3 ? q.trim() : raw.trim();
};

const searchCache = new Map<string, NominatimResult[]>();
const CACHE_LIMIT = 50;

const remember = (key: string, results: NominatimResult[]): NominatimResult[] => {
  if (results.length > 0) {
    if (searchCache.size >= CACHE_LIMIT) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
    searchCache.set(key, results);
  }
  return results;
};

const searchPhoton = async (query: string): Promise<NominatimResult[]> => {
  const url = `${PHOTON_BASE}/api/?q=${encodeURIComponent(query)}&limit=6&bbox=${VN_BBOX}`;
  const data = await fetchJson<{ features?: PhotonFeature[] }>(url, {
    headers: { 'Accept-Language': 'vi' },
  });

  const results = (data.features ?? [])
    .map(fromPhoton)
    .filter((r): r is NominatimResult => r !== null);

  return dedupe(results);
};

const searchNominatim = async (query: string): Promise<NominatimResult[]> => {
  const url = `${NOMINATIM_BASE}/search?` +
    `q=${encodeURIComponent(query + ' Việt Nam')}&` +
    `format=json&addressdetails=1&limit=6&countrycodes=vn`;

  const data = await fetchJson<NominatimResult[]>(url, {
    headers: { 'Accept-Language': 'vi' },
  });

  return (Array.isArray(data) ? data : []).filter(r => r && r.display_name);
};

export const searchAddress = async (query: string): Promise<NominatimResult[]> => {
  const keyword = query.trim();
  if (keyword.length < 3) return [];

  const cleaned = normalizeQuery(keyword);
  const key = normalizeKey(cleaned);
  const cached = searchCache.get(key);
  if (cached) return cached;

  let anyProviderOk = false;

  try {
    let results = await searchPhoton(cleaned);
    anyProviderOk = true;

    // Không có kết quả với câu đã lược từ nhiễu → thử lại nguyên văn
    if (results.length === 0 && cleaned !== keyword) {
      try {
        results = await searchPhoton(keyword);
      } catch {
        // giữ kết quả rỗng
      }
    }

    if (results.length > 0) return remember(key, results);
  } catch {
    // Photon lỗi/chặn → thử nguồn dự phòng bên dưới
  }

  try {
    const results = await searchNominatim(keyword);
    anyProviderOk = true;
    if (results.length > 0) return remember(key, results);
  } catch {
    // Nominatim cũng lỗi (thường do DNS bị chặn)
  }

  if (!anyProviderOk) {
    throw new Error('Không tải được gợi ý địa chỉ. Vui lòng kiểm tra kết nối mạng.');
  }

  return [];
};

export const reverseGeocode = async (lat: number, lon: number): Promise<NominatimResult | null> => {
  try {
    const data = await fetchJson<{ features?: PhotonFeature[] }>(
      `${PHOTON_BASE}/reverse?lat=${lat}&lon=${lon}&limit=1`,
    );
    const first = data.features?.[0];
    const result = first ? fromPhoton(first) : null;
    if (result) return result;
  } catch {
    // Photon lỗi → thử Nominatim bên dưới
  }

  try {
    const data = await fetchJson<NominatimResult>(
      `${NOMINATIM_BASE}/reverse?lat=${lat}&lon=${lon}&format=json&addressdetails=1&accept-language=vi`,
    );
    if (data && data.display_name) return data;
  } catch {
    // Nominatim không dùng được (DNS bị chặn) → trả null
  }

  return null;
};