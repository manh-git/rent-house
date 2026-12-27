/**
 * Resolve ý định vị trí -> TÂM + BÁN KÍNH.
 *
 * Nguyên tắc bắt buộc: toạ độ CHỈ đến từ bảng tra
 *   - địa danh: `landmark-map.ts` (đã kiểm chứng tay)
 *   - phường:   tâm phường tính từ `Addresses` trong DB
 *   - quận:     trung bình tâm các phường của quận
 * LLM có thể gợi ý TÊN địa điểm, nhưng không bao giờ cung cấp toạ độ.
 */
import {
  findDistrictByName,
  findDistrictMatch,
  findLandmarkByExactAlias,
  findLandmarkFuzzy,
  findLandmarkMatches,
  type LandmarkEntry,
  type LandmarkHint,
} from './landmark-map.js';
import {
  DEFAULT_RADIUS_KM,
  hasProximityKeyword,
  isValidHanoiCoords,
  parseRadiusKm,
} from './geo.util.js';
import { getDistrictCenter, getWardCenter, findWardInText } from './ward-lookup.js';
import type { GeoCenter, LocationIntent, ResolvedGeo } from './types.js';
import { normalizeText } from './vn-extract.util.js';

// ─────────────────────────────────────────────────────────────────────────────
// TRÍCH CỤM ĐỊA ĐIỂM
// ─────────────────────────────────────────────────────────────────────────────

/** Từ khoá mở đầu một cụm địa điểm. */
const PHRASE_ANCHORS = [
  'xung quanh',
  'lan can',
  'ban kinh',
  'trong vong',
  'khu vuc',
  'doi dien',
  'quanh',
  'cach',
  'gan',
  'sat',
  'canh',
];

/** Từ dừng: gặp là cắt cụm địa điểm. */
const PHRASE_STOPWORDS = new Set([
  'duoi',
  'tren',
  'toi',
  'khong',
  'qua',
  'co',
  'trong',
  'voi',
  'va',
  'thi',
  'la',
  'nao',
  'phong',
  'tro',
  'can',
  'thue',
  'tim',
  'kiem',
  'muon',
  'ban',
  'khoang',
  'tam',
  'khu',
  'vuc',
  'di',
  'den',
  'tu',
  'cach',
]);

/** Tiền tố chung không mang thông tin địa danh. */
const PHRASE_PREFIXES = ['truong'];

const trimPhrase = (phrase: string): string => {
  let tokens = phrase.split(/\s+/).filter(Boolean);

  while (tokens.length > 0 && PHRASE_PREFIXES.includes(tokens[0] as string)) tokens.shift();

  const kept: string[] = [];
  for (const token of tokens) {
    if (/^\d/.test(token)) break;
    if (PHRASE_STOPWORDS.has(token)) break;
    kept.push(token);
  }

  return kept.join(' ').trim();
};

/**
 * Lấy các cụm có thể là tên địa điểm ("gần Bách Khoa" -> "bach khoa").
 * Không dùng NLP: chỉ cắt theo từ khoá vị trí + số + từ dừng.
 */
export const extractLocationPhrases = (normalizedQuery: string): string[] => {
  const anchors = PHRASE_ANCHORS.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(?:^|[^a-z0-9])(${anchors})\\s+([a-z0-9 ]{2,60})`, 'g');

  const phrases: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = re.exec(normalizedQuery)) !== null) {
    // Chỉ lấy tối đa 5 token đầu để không nuốt cả câu
    const raw = (match[2] as string).split(/\s+/).slice(0, 5).join(' ');
    const phrase = trimPhrase(raw);
    if (phrase.length >= 2 && !phrases.includes(phrase)) phrases.push(phrase);
  }

  return phrases;
};

// ─────────────────────────────────────────────────────────────────────────────
// RESOLVE
// ─────────────────────────────────────────────────────────────────────────────

const centerFromLandmark = (entry: LandmarkEntry): GeoCenter => ({
  name: entry.name,
  lat: entry.lat,
  lng: entry.lng,
  kind: 'landmark',
  ward_name: entry.ward_name,
});

const centerFromHint = (hint: LandmarkHint): GeoCenter => ({
  name: hint.name,
  lat: hint.lat,
  lng: hint.lng,
  kind: 'landmark',
  ward_name: hint.ward_name,
});

/** Tra một cụm text -> tâm (địa danh chính xác/mờ, quận, phường). */
const resolvePhrase = async (
  phrase: string,
): Promise<{ center: GeoCenter; matched_text: string } | null> => {
  const text = normalizeText(phrase);
  if (text.length < 2) return null;

  // "quận Cầu Giấy" -> bỏ tiền tố để tra đúng quận, tránh khớp nhầm
  // thành phường "Cầu Giấy" hoặc fuzzy ra "AEON Hà Đông".
  const withoutDistrictPrefix = text.replace(/^(?:quan|huyen|q\.?)\s+/, '').trim();
  const hasDistrictPrefix = withoutDistrictPrefix !== text;

  if (hasDistrictPrefix) {
    const district = findDistrictByName(withoutDistrictPrefix);
    if (district) {
      const center = await getDistrictCenter(district.name);
      if (center) {
        return {
          center: {
            name: `quận ${center.name}`,
            lat: center.lat,
            lng: center.lng,
            kind: 'district',
            ward_name: null,
          },
          matched_text: withoutDistrictPrefix,
        };
      }
    }
  }

  const exact = findLandmarkByExactAlias(text);
  if (exact) return { center: centerFromLandmark(exact), matched_text: text };

  // Quận khớp CHÍNH XÁC phải đứng trước fuzzy: "ha dong" không được fuzzy
  // thành "aeon ha dong" (một trung tâm thương mại ở rìa quận).
  const district = findDistrictByName(text);
  if (district) {
    const center = await getDistrictCenter(district.name);
    if (center) {
      return {
        center: {
          name: `quận ${center.name}`,
          lat: center.lat,
          lng: center.lng,
          kind: 'district',
          ward_name: null,
        },
        matched_text: text,
      };
    }
  }

  const fuzzy = findLandmarkFuzzy(text);
  if (fuzzy) return { center: centerFromLandmark(fuzzy), matched_text: text };

  const ward = await findWardInText(text);
  if (ward) {
    const center = await getWardCenter(ward.ward_id);
    if (center) {
      return {
        center: {
          name: center.ward_name,
          lat: center.lat,
          lng: center.lng,
          kind: 'ward',
          ward_name: center.ward_name,
        },
        matched_text: text,
      };
    }
  }

  return null;
};

export interface ResolveGeoResult {
  /** Null nghĩa là không xác định được tâm -> KHÔNG lọc bán kính. */
  geo: ResolvedGeo | null;
  /** Cụm không tra được trong bảng (để đưa vào unmatched_terms). */
  unmatched_text: string | null;
  /** Ghi chú debug. */
  notes: string[];
}

/**
 * Resolve ý định vị trí.
 *
 * @param intent       kết quả gộp rules + LLM (chỉ có text + radius + mode)
 * @param normalizedQuery câu đã bỏ dấu, dùng để trích cụm địa điểm
 * @param hints        địa danh đã khớp sẵn trong câu
 * @param maskedQuery  câu đã che địa danh (dùng để khớp phường/quận)
 */
export const resolveGeoIntent = async (
  intent: LocationIntent,
  normalizedQuery: string,
  hints: LandmarkHint[],
  maskedQuery: string,
): Promise<ResolveGeoResult> => {
  const notes: string[] = [];

  const radius = intent.radius_km;
  const radiusSource: 'explicit' | 'default' = radius === null ? 'default' : 'explicit';
  const radiusKm = radius ?? DEFAULT_RADIUS_KM;

  const wantRadius =
    intent.mode === 'radius' ||
    radius !== null ||
    hasProximityKeyword(normalizedQuery);

  if (!wantRadius) {
    return { geo: null, unmatched_text: null, notes };
  }

  // 1) Text do LLM/rules trả về — vẫn phải tra bảng, không tin toạ độ
  if (intent.text) {
    const resolved = await resolvePhrase(intent.text);
    if (resolved) {
      return {
        geo: {
          center: resolved.center,
          radius_km: radiusKm,
          radius_source: radiusSource,
          mode: 'radius',
          matched_text: resolved.matched_text,
        },
        unmatched_text: null,
        notes,
      };
    }
  }

  // 2) Cụm địa điểm trích từ câu ("gần Bách Khoa" -> "bach khoa")
  for (const phrase of extractLocationPhrases(normalizedQuery)) {
    const resolved = await resolvePhrase(phrase);
    if (resolved) {
      return {
        geo: {
          center: resolved.center,
          radius_km: radiusKm,
          radius_source: radiusSource,
          mode: 'radius',
          matched_text: resolved.matched_text,
        },
        unmatched_text: null,
        notes,
      };
    }
  }

  // 3) Địa danh đã khớp sẵn khi quét câu
  if (hints.length > 0) {
    const hint = hints[0] as LandmarkHint;
    if (isValidHanoiCoords(hint.lat, hint.lng)) {
      return {
        geo: {
          center: centerFromHint(hint),
          radius_km: radiusKm,
          radius_source: radiusSource,
          mode: 'radius',
          matched_text: hint.matched_term,
        },
        unmatched_text: null,
        notes,
      };
    }
    notes.push(`Bỏ toạ độ không hợp lệ của địa danh "${hint.name}"`);
  }

  // 4) Quận nêu rõ ("quận Cầu Giấy") hoặc phường trong câu còn lại
  const district = findDistrictMatch(maskedQuery);
  if (district) {
    const center = await getDistrictCenter(district.district_name);
    if (center) {
      return {
        geo: {
          center: {
            name: `quận ${center.name}`,
            lat: center.lat,
            lng: center.lng,
            kind: 'district',
            ward_name: null,
          },
          radius_km: radiusKm,
          radius_source: radiusSource,
          mode: 'radius',
          matched_text: normalizeText(district.district_name),
        },
        unmatched_text: null,
        notes,
      };
    }
  }

  const ward = await findWardInText(maskedQuery);
  if (ward) {
    const center = await getWardCenter(ward.ward_id);
    if (center) {
      return {
        geo: {
          center: {
            name: center.ward_name,
            lat: center.lat,
            lng: center.lng,
            kind: 'ward',
            ward_name: center.ward_name,
          },
          radius_km: radiusKm,
          radius_source: radiusSource,
          mode: 'radius',
          matched_text: normalizeText(ward.ward_name),
        },
        unmatched_text: null,
        notes,
      };
    }
  }

  // Không tra được -> KHÔNG lọc bán kính (tránh lọc chết), báo cho người dùng
  const phrases = extractLocationPhrases(normalizedQuery);
  const unmatched =
    (intent.text ? normalizeText(intent.text) : null) ?? phrases[0] ?? null;

  if (unmatched) {
    notes.push(`Không có địa danh "${unmatched}" trong bảng tra — bỏ lọc bán kính`);
  } else {
    notes.push('Không xác định được tâm để lọc bán kính — bỏ lọc bán kính');
  }

  return { geo: null, unmatched_text: unmatched, notes };
};

// ─────────────────────────────────────────────────────────────────────────────
// CÂU CHỈ HỎI VỊ TRÍ
// ─────────────────────────────────────────────────────────────────────────────

const SEMANTIC_STOPWORDS = new Set([
  'phong',
  'tro',
  'cho',
  'thue',
  'can',
  'ho',
  'nha',
  'o',
  'tai',
  'khu',
  'vuc',
  'gan',
  'quanh',
  'xung',
  'lan',
  'can',
  'cach',
  'ban',
  'kinh',
  'trong',
  'vong',
  'sat',
  'doi',
  'dien',
  'duoi',
  'tren',
  'toi',
  'da',
  'khong',
  'qua',
  'tam',
  'khoang',
  'gia',
  'co',
  'va',
  'voi',
  'tim',
  'kiem',
  'muon',
  'thue',
  'la',
  'nao',
  'gi',
  'km',
  'm',
  'met',
  'ki',
  'lo',
  'met',
  'vuong',
  'trieu',
  'nghin',
  'ngan',
  'ty',
  'ruoi',
  'phong',
  'ngu',
  'tam',
  'wc',
  've',
  'sinh',
]);

/**
 * Câu có phải CHỈ hỏi vị trí (không mô tả tự do) hay không.
 * "phòng gần Bách Khoa" -> true; "phòng yên tĩnh gần Bách Khoa" -> false.
 *
 * Dùng để tăng trọng số khoảng cách khi xếp hạng.
 */
export const isLocationOnlyQuery = (normalizedQuery: string, locationTerms: string[]): boolean => {
  let rest = normalizedQuery;

  for (const term of locationTerms) {
    if (!term) continue;
    rest = rest.replace(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ' ');
  }

  // Bỏ số + đơn vị (km/m/m2/triệu/phòng ngủ...) và mọi token không phải chữ cái
  rest = rest
    .replace(/\d+(?:[.,]\d+)?\s*(?:km|kilomet|cay so|met|m2|m²|m|trieu|tr|nghin|ngan|k|ty|phong ngu|pn)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ');

  const tokens = rest
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !SEMANTIC_STOPWORDS.has(t));

  return tokens.length === 0;
};
