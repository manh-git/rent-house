/**
 * Tiện ích TOÁN HỌC cho tìm kiếm theo bán kính.
 *
 * Nguyên tắc cốt lõi của tính năng:
 *   LLM CHỈ trả tên địa điểm + bán kính. TOÀN BỘ toạ độ do code tra bảng
 *   (`landmark-map.ts`, `ward-lookup.ts`) — LLM không bao giờ được trả lat/lng,
 *   vì toạ độ do model "đoán" nghe rất hợp lý nhưng thường sai.
 *
 * File này KHÔNG truy cập DB, không gọi mạng => test được thuần tuý.
 */

export interface Coords {
  lat: number;
  lng: number;
}

export const EARTH_RADIUS_KM = 6371;

/** Bán kính hợp lệ: 0.3 km .. 10 km. */
export const MIN_RADIUS_KM = 0.3;
export const MAX_RADIUS_KM = 10;
/** Không nói bán kính -> 3 km. */
export const DEFAULT_RADIUS_KM = 3;

/**
 * Khung bao Hà Nội (đã nới so với đề bài để không loại oan Ba Vì / Sóc Sơn).
 * Trùng với HANOI_BBOX trong scripts/import-nhatro-tong-hop.ts.
 */
export const HANOI_BBOX = {
  minLat: 20.5,
  maxLat: 21.4,
  minLng: 105.2,
  maxLng: 106.2,
} as const;

/** Toạ độ dùng được: không null, không phải (0,0), nằm trong khung Hà Nội. */
export const isValidHanoiCoords = (lat: unknown, lng: unknown): boolean => {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === 0 || b === 0) return false;
  return (
    a >= HANOI_BBOX.minLat &&
    a <= HANOI_BBOX.maxLat &&
    b >= HANOI_BBOX.minLng &&
    b <= HANOI_BBOX.maxLng
  );
};

/** Khoảng cách haversine (km) giữa 2 toạ độ. */
export const haversineKm = (a: Coords, b: Coords): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** "850 m" dưới 1 km, "1,2 km" từ 1 km (dấu phẩy thập phân kiểu Việt Nam). */
export const formatDistance = (km: number | null): string | null => {
  if (km === null || !Number.isFinite(km)) return null;
  if (km < 1) return `${Math.max(0, Math.round(km * 1000))} m`;
  return `${(Math.round(km * 10) / 10).toFixed(1).replace('.', ',')} km`;
};

/** "3 km" / "0,5 km" — dùng trong câu cảnh báo. */
export const formatRadius = (km: number): string =>
  `${String(Math.round(km * 10) / 10).replace('.', ',')} km`;

// ─────────────────────────────────────────────────────────────────────────────
// TỪ KHOÁ VỊ TRÍ
// ─────────────────────────────────────────────────────────────────────────────

/** Từ khiến câu được hiểu là tìm THEO BÁN KÍNH (không phải theo phường). */
const PROXIMITY_WORDS = [
  'gan',
  'quanh',
  'xung quanh',
  'lan can',
  'cach',
  'ban kinh',
  'trong vong',
  'khu vuc',
  'sat',
  'canh',
  'doi dien',
];

/** Từ đứng ngay trước "m"/"mét" mới được coi là đơn vị khoảng cách. */
export const METER_DISTANCE_QUALIFIERS = ['cach', 'ban kinh', 'trong vong', 'duoi', 'toi da'];

const wordBounded = (haystack: string, needle: string): boolean => {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(haystack);
};

/**
 * Con số đứng sau "m"/"mét" có phải KHOẢNG CÁCH không (chứ không phải diện tích)?
 * Xét ~40 ký tự trước số để "cách RMIT 500m" vẫn nhận ra.
 */
export const hasMeterDistanceQualifier = (normalizedText: string, numberIndex: number): boolean => {
  const before = normalizedText.slice(Math.max(0, numberIndex - 40), numberIndex);
  return METER_DISTANCE_QUALIFIERS.some((q) => wordBounded(before, q));
};

/** Câu có từ chỉ vị trí tương đối ("gần", "quanh", "cách"...) hay không. */
export const hasProximityKeyword = (normalizedQuery: string): boolean =>
  PROXIMITY_WORDS.some((word) => wordBounded(normalizedQuery, word));

export interface ParsedRadius {
  km: number;
  /** Luôn là 'explicit' — giá trị mặc định do tầng trên quyết định. */
  source: 'explicit';
  /** Chuỗi gốc đã khớp, để debug/ghi log. */
  raw: string;
}

/**
 * Regex bán kính. Lưu ý các bẫy đã gặp:
 *  - `m2`, `m²`, `m vuông` là DIỆN TÍCH, không phải khoảng cách.
 *  - "30m" trần trụi thường là diện tích => chỉ nhận khi có "cách/bán kính/trong vòng".
 *  - "3-5km" => lấy cận TRÊN (5 km) làm bán kính, không dùng 3 km làm cận dưới.
 *  - "cây số" là cách nói miệng của km.
 */
const RADIUS_RE =
  /(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|den|toi)\s*(\d+(?:[.,]\d+)?))?\s*(km|kilomet|cay so|met|m)\b(?!\s*(?:[2²]|v|vuong))/g;

const toFloat = (raw: string): number => parseFloat(raw.replace(',', '.'));

/**
 * Đọc bán kính (km) trong câu đã bỏ dấu + lowercase.
 *
 * Quét TẤT CẢ các lần khớp chứ không chỉ lần đầu: câu
 * "phòng 30m cách Bách Khoa 2km" có "30m" (diện tích, bị bỏ qua)
 * đứng trước "2km" (bán kính thật).
 */
export const parseRadiusKm = (normalizedQuery: string): ParsedRadius | null => {
  const text = normalizedQuery ?? '';
  RADIUS_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = RADIUS_RE.exec(text)) !== null) {
    const unit = match[3] ?? '';
    const isMeter = unit === 'm' || unit === 'met';

    if (isMeter) {
      // Chỉ coi "m"/"mét" là khoảng cách khi đứng sau từ khoá phù hợp
      // trong ~40 ký tự trước đó ("cách RMIT 500m" vẫn hợp lệ).
      if (!hasMeterDistanceQualifier(text, match.index)) continue;
    }

    const a = toFloat(match[1] as string);
    const b = match[2] ? toFloat(match[2]) : null;
    if (!Number.isFinite(a)) continue;

    const raw = Math.max(a, b ?? 0);
    if (raw <= 0) continue;

    const km = isMeter ? raw / 1000 : raw;
    const clamped = Math.min(Math.max(km, MIN_RADIUS_KM), MAX_RADIUS_KM);

    return { km: Math.round(clamped * 100) / 100, source: 'explicit', raw: match[0] };
  }

  return null;
};

/** Nới bán kính khi không có kết quả (×1.5, tối đa 10 km). */
export const relaxRadiusKm = (km: number): number =>
  Math.min(MAX_RADIUS_KM, Math.round(km * 1.5 * 100) / 100);

/** Trọng số mặc định cho điểm ngữ nghĩa (phần còn lại dành cho khoảng cách). */
export const DEFAULT_DISTANCE_WEIGHT = 0.2;
/** Khi người dùng CHỈ hỏi vị trí, ưu tiên khoảng cách hơn. */
export const LOCATION_ONLY_DISTANCE_WEIGHT = 0.6;
