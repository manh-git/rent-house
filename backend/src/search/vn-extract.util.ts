/**
 * Trích xuất bộ lọc bằng LUẬT (rule-based) cho tiếng Việt.
 *
 * Dùng cho 2 mục đích:
 *  1. Fallback khi LLM lỗi / chưa cấu hình API key → tìm kiếm không bao giờ chết.
 *  2. Hậu kiểm số liệu LLM trả về (LLM hay nhầm "3 triệu rưỡi" thành 3000000).
 *
 * Quy ước đọc số tiếng Việt:
 *   "3 triệu" / "3tr" / "3 tr"        -> 3.000.000
 *   "3 triệu rưỡi" / "3tr5" / "3 triệu 5" -> 3.500.000
 *   "3,5 triệu" / "3.5 triệu"         -> 3.500.000
 *   "3.500.000" / "3 500 000"         -> 3.500.000
 *   "300k" / "300 nghìn"              -> 300.000
 *   "dưới 3 triệu" / "tối đa" / "đổ lại" -> chỉ có price_max
 *   "trên 2 triệu" / "tối thiểu" / "trở lên" -> chỉ có price_min
 *   "khoảng 2-3 triệu" / "từ 2 đến 3 triệu"  -> price_min + price_max
 *   Tìm phòng hiểu giá trần trụi là giá chính xác. Tìm bạn ở ghép mặc định dùng ngân sách tối đa.
 */
import {
  AMENITY_KEYS,
  type AmenityKey,
  type LandmarkHint,
  type LocationIntent,
  type SearchFilters,
} from './types.js';
import { hasMeterDistanceQualifier, hasProximityKeyword, parseRadiusKm } from './geo.util.js';

/** Bỏ dấu tiếng Việt. */
export const stripDiacritics = (text: string): string =>
  (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');

/** Chuẩn hoá để so khớp: bỏ dấu, lowercase, gộp khoảng trắng. */
export const normalizeText = (text: string): string =>
  stripDiacritics(text).toLowerCase().replace(/\s+/g, ' ').trim();

// ─────────────────────────────────────────────────────────────────────────────
// SỐ TIỀN
// ─────────────────────────────────────────────────────────────────────────────

const UNIT_MULTIPLIER: Record<string, number> = {
  trieu: 1_000_000,
  tr: 1_000_000,
  ty: 1_000_000_000,
  ti: 1_000_000_000,
  nghin: 1_000,
  ngan: 1_000,
  k: 1_000,
};

const UNIT_PATTERN = 'trieu|tr|ty|ti|nghin|ngan|k';

/**
 * Đơn vị có bị dính vào từ dài hơn không?
 *
 * "1km" từng bị đọc thành "1k" = 1.000đ (và "3-5km" thành 3.000–5.000đ),
 * khiến câu tìm theo bán kính bị kèm bộ lọc giá vô nghĩa.
 * Cho phép chữ SỐ ngay sau đơn vị để giữ "3tr5" = 3,5 triệu.
 */
const isUnitGluedToWord = (text: string, matchEnd: number): boolean =>
  /[a-z]/.test(text[matchEnd] ?? '');

/**
 * Chuẩn hoá chuỗi trước khi đọc số:
 * - "3.500.000" / "3,500,000" / "3 500 000" -> "3500000"
 * - "3,5" (thập phân) -> "3.5"
 */
const normalizeNumberText = (raw: string): string => {
  let s = normalizeText(raw);

  // Bỏ dấu phân cách hàng nghìn (chỉ khi theo sau đúng 3 chữ số)
  let prev = '';
  let guard = 0;
  while (s !== prev && guard < 8) {
    prev = s;
    s = s.replace(/(\d)[.,\s](?=\d{3}(?!\d))/g, '$1');
    guard += 1;
  }

  // Dấu phẩy thập phân: "3,5" -> "3.5"
  s = s.replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2');

  return s;
};

interface MoneyRange {
  min: number | null;
  max: number | null;
  minExclusive?: true;
}

const MAX_QUALIFIERS = [
  'duoi',
  'toi da',
  'khong qua',
  'do lai',
  'tro xuong',
  'be hon',
  'it hon',
  'nho hon',
  'max',
  '<',
];

const MIN_QUALIFIERS = [
  'tren',
  'toi thieu',
  'tro len',
  'lon hon',
  'nhieu hon',
  'it nhat',
  'min',
  '>=',
  '>',
];

const hasAnyQualifier = (text: string, list: string[]): boolean =>
  list.some((q) => /^[a-z]/.test(q)
    ? new RegExp(`\\b${q}\\b`).test(text)
    : text.includes(q));

/**
 * Kiểm tra từ định lượng nằm NGAY TRƯỚC con số (trong ~28 ký tự).
 * Tránh trường hợp "dưới 3 triệu, 25m2" khiến diện tích bị hiểu là cận trên.
 */
const hasQualifierNear = (text: string, index: number, list: string[]): boolean => {
  const window = text.slice(Math.max(0, index - 28), index);
  return list.some((q) => window.includes(q));
};

/**
 * Đọc số tiền trong câu. Trả về { min, max } (VND).
 * Không tìm thấy -> { min: null, max: null }.
 */
export const parseVietnameseMoney = (raw: string, bareAsExact = false): MoneyRange => {
  const text = normalizeNumberText(raw);

  // 1) Khoảng giá: "2-3 trieu", "tu 2 den 3 trieu", "khoang 2 toi 3 trieu",
  //    "tu 5 trieu den 10 trieu", "500k den 1 trieu", "5.000.000 den 10.000.000".
  //
  //    MỖI BÊN tự mang đơn vị riêng; bên thiếu đơn vị thì mượn của bên kia
  //    ("tu 5 den 10 trieu" => 5 trieu .. 10 trieu).
  const rangeRe = new RegExp(
    `(?<![a-z0-9])(\\d+(?:\\.\\d+)?)\\s*(?:(${UNIT_PATTERN}))?\\s*` +
      `(?:-|~|den|toi|->|→)\\s*` +
      `(\\d+(?:\\.\\d+)?)\\s*(?:(${UNIT_PATTERN}))?`,
    'g',
  );

  let rangeMatch: RegExpExecArray | null;
  while ((rangeMatch = rangeRe.exec(text)) !== null) {
    // An toàn: tránh vòng lặp vô hạn nếu regex khớp chuỗi rỗng
    if (rangeRe.lastIndex === rangeMatch.index) rangeRe.lastIndex += 1;

    const first = Number(rangeMatch[1]);
    const second = Number(rangeMatch[3]);
    if (!Number.isFinite(first) || !Number.isFinite(second)) continue;

    const unitFirst = rangeMatch[2];
    const unitSecond = rangeMatch[4];

    const rangeEnd = (rangeMatch.index ?? 0) + rangeMatch[0].length;

    // "3-5km": đơn vị "k" dính vào "m" => đây là BÁN KÍNH, không phải giá.
    // Bỏ qua lần khớp này nhưng vẫn quét tiếp (câu có thể có giá ở chỗ khác).
    if (unitSecond !== undefined && isUnitGluedToWord(text, rangeEnd)) continue;

    const multiplierFirst = unitFirst
      ? UNIT_MULTIPLIER[unitFirst] ?? 1
      : unitSecond
        ? UNIT_MULTIPLIER[unitSecond] ?? 1
        : 1;
    const multiplierSecond = unitSecond
      ? UNIT_MULTIPLIER[unitSecond] ?? 1
      : unitFirst
        ? UNIT_MULTIPLIER[unitFirst] ?? 1
        : 1;

    let lo = Math.min(first * multiplierFirst, second * multiplierSecond);
    let hi = Math.max(first * multiplierFirst, second * multiplierSecond);

    // Không có đơn vị nào => chỉ nhận nếu là số tiền thật (>= 100.000),
    // nhờ vậy "20-25 tuổi", "2-3 phòng ngủ" không bị đọc thành giá.
    if (!unitFirst && !unitSecond && hi < 100_000) continue;

    lo = Math.round(lo);
    hi = Math.round(hi);
    if (hi < 100_000) continue;

    return { min: lo, max: hi };
  }

  // 2) Một số duy nhất, có thể kèm hậu tố "ruoi" / chữ số lẻ ("3tr5")
  const singleRe = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_PATTERN})?`, 'g');

  /**
   * Quét TẤT CẢ các con số, không chỉ số đầu tiên.
   * Vì sao: câu "ở ghép với bạn nữ 20-25 tuổi, giá 2tr" có "20" đứng trước —
   * nếu chỉ xét số đầu thì sẽ bỏ sót giá thật đứng sau.
   */
  for (const single of text.matchAll(singleRe)) {
    const base = Number(single[1]);
    if (!Number.isFinite(base)) continue;

    const unitWord = single[2];
    const matchEnd = (single.index ?? 0) + (single[0]?.length ?? 0);

    // "1km", "3 trong" ... : đơn vị thật ra là đầu một từ khác -> bỏ qua
    if (unitWord !== undefined && isUnitGluedToWord(text, matchEnd)) continue;

    const multiplier = unitWord ? UNIT_MULTIPLIER[unitWord] ?? 1 : 1;

    // Phần còn lại NGAY SAU con số — dùng để đọc "3tr5" / "3 triệu rưỡi"
    const after = text.slice((single.index ?? 0) + single[0].length);

    let extraDigit: string | undefined;
    let isRuoi = false;

    // "3tr5" / "2tr5" — chữ số dính liền ngay sau đơn vị
    const adjacent = /^(\d)(?![\d.])/.exec(after);
    if (adjacent) {
      extraDigit = adjacent[1];
    } else {
      // "3 triệu 5" — chỉ coi là phần thập phân khi nó ĐỨNG CUỐI CÂU,
      // tránh "4 triệu 2 phòng ngủ" bị đọc thành 4.2 triệu.
      const spaced = /^\s+(\d)(?![\d.])/.exec(after);
      if (spaced) {
        const rest = after.slice(spaced[0].length);
        if (rest.trim().length === 0) extraDigit = spaced[1];
      }
    }

    if (/^\s*ruoi\b/.test(after)) isRuoi = true;

    let value = base;
    // "3tr5" -> 3.5 ; "3 trieu 5" -> 3.5
    if (extraDigit !== undefined) value = Number(`${base}.${extraDigit}`);
    // "3 trieu ruoi" -> 3.5
    if (isRuoi) value = Math.floor(base) + 0.5;

    // Không có đơn vị và số quá nhỏ (vd "3", "20-25") => không phải giá tiền
    if (multiplier === 1 && value < 100_000) continue;

    const amount = Math.round(value * multiplier);

    // 3) Xác định đây là cận trên hay cận dưới.
    //    Từ định lượng có thể đứng TRƯỚC ("dưới 3 triệu") hoặc SAU ("3 triệu trở lên").
    const matchIndex = single.index ?? 0;
    const beforeText = text.slice(Math.max(0, matchIndex - 28), matchIndex);
    const afterText = text.slice(matchEnd, matchEnd + 24);

    if (
      hasAnyQualifier(beforeText, MAX_QUALIFIERS) ||
      /\bngan sach\s*$/.test(beforeText) ||
      /\bkhong (?:cao |lon |nhieu )?hon\s*$/.test(beforeText) ||
      hasAnyQualifier(afterText, ['tro xuong', 'do lai', 'tro lai'])
    ) {
      return { min: null, max: amount };
    }
    if (/\bhon\s*$/.test(beforeText)) {
      return { min: amount, max: null, minExclusive: true };
    }
    if (
      hasAnyQualifier(beforeText, MIN_QUALIFIERS) ||
      hasAnyQualifier(afterText, ['tro len', 'tro di'])
    ) {
      return { min: amount, max: null };
    }

    return { min: bareAsExact ? amount : null, max: amount };
  }

  return { min: null, max: null };
};

// ─────────────────────────────────────────────────────────────────────────────
// DIỆN TÍCH
// ─────────────────────────────────────────────────────────────────────────────

/** Đơn vị diện tích, đứng trước nó không được là chữ cái ("km" không phải "m"). */
const AREA_UNIT_PATTERN = 'm2|m²|mv|met vuong|m(?![a-z0-9])';
const AREA_UNIT = `((?<![a-z])(?:${AREA_UNIT_PATTERN}))`;

/**
 * "m"/"mét" trần trụi rất nhập nhằng: "phòng 30m" là diện tích nhưng
 * "cách RMIT 500m" là khoảng cách. Chỉ coi là diện tích khi KHÔNG nằm sau
 * "cách/bán kính/trong vòng".
 */
const isDistanceUnit = (unit: string, text: string, numberIndex: number): boolean =>
  (unit === 'm' || unit === 'met') && hasMeterDistanceQualifier(text, numberIndex);

/**
 * Che các cụm GIÁ TIỀN trước khi đọc diện tích.
 *
 * Vì sao: "dưới 3 triệu 25m2" — chữ "dưới" thuộc về giá, nhưng nếu để nguyên
 * thì `hasQualifierNear` sẽ hiểu "25m2" là diện tích TỐI ĐA. Che cả cụm
 * "dưới 3 triệu" đi để từ định lượng không "lây" sang diện tích.
 */
const maskMoneyPhrases = (text: string): string =>
  text.replace(
    /(?:duoi|tren|toi da|toi thieu|khong qua|do lai|tro xuong|tro len|khoang)?\s*\d+(?:[.,]\d+)?\s*(?:trieu|tr|ty|ti|nghin|ngan|k)\b/g,
    ' ',
  );

/**
 * Che cụm KHOẢNG CÁCH (km). "quanh Hồ Gươm 3-5km" không phải 3-5 m²;
 * nếu để nguyên, "km" có thể bị đọc thành đơn vị "m" khi có khoảng trắng.
 */
const maskKmPhrases = (text: string): string =>
  text.replace(/\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?\s*(?:km|kilomet|cay so)\b/g, ' ');

export const parseArea = (raw: string, bareAsExact = false): MoneyRange => {
  const text = maskKmPhrases(maskMoneyPhrases(normalizeNumberText(raw)));

  // Khoảng diện tích: "20-30m2", "tu 10m2 den 30m2", "10 den 30 m2".
  // Mỗi số có thể mang đơn vị riêng; chỉ cần MỘT bên có đơn vị (nếu không,
  // "10-30" là con số trần trụi, không đủ căn cứ).
  const rangeRe = new RegExp(
    `(?<![a-z0-9])(\\d+(?:\\.\\d+)?)\\s*(?:${AREA_UNIT})?\\s*` +
      `(?:-|~|den|toi|->|→)\\s*` +
      `(\\d+(?:\\.\\d+)?)\\s*(?:${AREA_UNIT})?`,
    'g',
  );

  let rangeMatch: RegExpExecArray | null;
  while ((rangeMatch = rangeRe.exec(text)) !== null) {
    if (rangeRe.lastIndex === rangeMatch.index) rangeRe.lastIndex += 1;

    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[3]);
    const unitFirst = rangeMatch[2] ?? '';
    const unitSecond = rangeMatch[4] ?? '';

    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    // Không có đơn vị nào -> chưa chắc là diện tích
    if (!unitFirst && !unitSecond) continue;

    // "cách RMIT 500m" là khoảng cách, không phải diện tích
    if (unitFirst && isDistanceUnit(unitFirst, text, rangeMatch.index)) continue;

    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo < 5 || hi > 1000) continue;

    return { min: lo, max: hi };
  }

  const singleRe = new RegExp(`(?<![a-z0-9])(\\d+(?:\\.\\d+)?)\\s*${AREA_UNIT}`);
  const single = singleRe.exec(text);
  if (!single) return { min: null, max: null };

  const unit = single[2] ?? '';
  if (isDistanceUnit(unit, text, single.index)) return { min: null, max: null };

  const value = Number(single[1]);
  if (!Number.isFinite(value) || value < 5 || value > 1000) return { min: null, max: null };

  const matchIndex = single.index;
  const afterText = text.slice(matchIndex + single[0].length, matchIndex + single[0].length + 24);
  if (
    hasQualifierNear(text, matchIndex, MAX_QUALIFIERS) ||
    hasAnyQualifier(afterText, ['tro xuong', 'do lai', 'tro lai'])
  ) {
    return { min: null, max: value };
  }
  if (
    hasQualifierNear(text, matchIndex, MIN_QUALIFIERS) ||
    hasAnyQualifier(afterText, ['tro len', 'tro di'])
  ) {
    return { min: value, max: null };
  }
  // "phòng 25m2" thường là diện tích mong muốn tối thiểu
  return { min: value, max: null };
};

// ─────────────────────────────────────────────────────────────────────────────
// SỐ PHÒNG
// ─────────────────────────────────────────────────────────────────────────────

export const parseRoomCounts = (raw: string): { bedrooms: number | null; bathrooms: number | null } => {
  const text = normalizeNumberText(raw);

  const bedroomMatch = /(\d+)\s*(?:phong ngu|pn\b|ngu\b)/.exec(text);
  const bathroomMatch = /(\d+)\s*(?:phong tam|phong wc|wc\b|ve sinh|vs\b|toilet)/.exec(text);

  const toRoom = (m: RegExpExecArray | null): number | null => {
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 1 && n <= 20 ? n : null;
  };

  return { bedrooms: toRoom(bedroomMatch), bathrooms: toRoom(bathroomMatch) };
};

// ─────────────────────────────────────────────────────────────────────────────
// TIỆN ÍCH (chỉ các cột có thật)
// ─────────────────────────────────────────────────────────────────────────────

const AMENITY_SYNONYMS: Record<AmenityKey, string[]> = {
  has_wifi: ['wifi', 'wi-fi', 'wi fi', 'mang internet', 'internet', 'mang'],
  has_air_con: ['dieu hoa', 'may lanh', 'dieu hoa nhiet do', 'air conditioner'],
  has_parking: ['cho de xe', 'de xe', 'gui xe', 'bai xe', 'nha xe', 'gara', 'cho dau xe'],
  furnished: ['noi that', 'day du noi that', 'full noi that', 'co noi that'],
  has_balcony: ['ban cong', 'logia', 'lô gia'],
};

export const extractAmenities = (raw: string): AmenityKey[] => {
  const text = normalizeText(raw);
  const found: AmenityKey[] = [];

  for (const key of AMENITY_KEYS) {
    const synonyms = AMENITY_SYNONYMS[key];
    if (synonyms.some((s) => text.includes(s))) found.push(key);
  }

  return found;
};

/**
 * Các khái niệm người dùng hay hỏi nhưng DB KHÔNG có cột tương ứng.
 * Chỉ để hiển thị/debug, không dùng làm điều kiện SQL.
 */
const UNMATCHED_CONCEPTS = [
  'gac xep',
  'gac lung',
  'nuoi meo',
  'cho nuoi meo',
  'nuoi cho',
  'thu cung',
  'chung cu mini',
  'yen tinh',
  'khong on ao',
  'gan cho',
  'gan truong',
  'gan sieu thi',
  'gan benh vien',
  'gan trung tam',
  'chung chu',
  'khong chung chu',
  'o ghep',
  'gio giac tu do',
  'khong gioi han gio giac',
  'co cua so',
  'thoang mat',
  'sach se',
  'moi xay',
  'an ninh tot',
  'phu hop sinh vien',
  'cho sinh vien',
  'nau an trong phong',
  'tu lanh',
  'may giat',
  'tu quan ao',
];

export const extractUnmatchedTerms = (raw: string): string[] => {
  const text = normalizeText(raw);
  const found = UNMATCHED_CONCEPTS.filter((term) => text.includes(term));
  // Bỏ các term bị bao bởi term dài hơn (vd "gac" khi đã có "gac xep")
  return Array.from(new Set(found))
    .filter((term) => !found.some((other) => other !== term && other.includes(term)))
    .slice(0, 10);
};

/** Nhận diện loại tin: DB hiện dùng 'rent'. */
export const extractPostType = (raw: string): string | null => {
  const text = normalizeText(raw);
  const rentSignals = ['cho thue', 'thue', 'phong tro', 'nha tro', 'can ho', 'studio', 'o ghep'];
  return rentSignals.some((s) => text.includes(s)) ? 'rent' : null;
};

/**
 * Nhận diện yêu cầu GIỚI TÍNH người thuê ("phòng cho nam", "ưu tiên nữ").
 *
 * Chỉ nhận khi có cụm thể hiện RÀNG BUỘC rõ ràng; "nam nữ đều được"/"không giới hạn"
 * trả về null. Tin đăng không có cột giới tính nên bộ lọc này dựa vào câu chữ của tin.
 */
export const GENDER_ANY_PATTERNS = [
  'nam nu',
  'nu nam',
  'nam va nu',
  'nu va nam',
  'ca hai gioi',
  'khong gioi han',
  'khong yeu cau gioi',
  'gioi tinh nao cung',
  'bat ke gioi',
];

/** Cụm thể hiện tin CHỈ DÀNH CHO NỮ (dùng để loại khi người dùng tìm phòng cho nam). */
export const FEMALE_ONLY_PATTERNS = [
  'uu tien nu',
  'chi cho nu',
  'cho nu thue',
  'danh cho nu',
  'nu thue',
  'o ghep nu',
  'ban nu',
  'phong nu',
  'con gai',
];

/** Cụm thể hiện tin CHỈ DÀNH CHO NAM (dùng để loại khi người dùng tìm phòng cho nữ). */
export const MALE_ONLY_PATTERNS = [
  'uu tien nam',
  'chi cho nam',
  'cho nam thue',
  'danh cho nam',
  'nam thue',
  'o ghep nam',
  'ban nam',
  'phong nam',
  'nam gioi',
  'con trai',
];

export const extractGenderIntent = (raw: string): 'male' | 'female' | null => {
  const text = normalizeText(raw);
  if (GENDER_ANY_PATTERNS.some((p) => text.includes(p))) return null;

  // "cho nam" / "cho nữ" / "cho 1 bạn nam" — dạng phổ biến nhất.
  // Dùng biên từ để không khớp nhầm "cho nuôi", "cho năm".
  const restricted = (gender: 'nam' | 'nu') =>
    new RegExp(
      `(?:^|[^a-z])(?:cho|danh cho|chi cho|uu tien|danh rieng cho)` +
        `(?:[^a-z]+(?:cac|cac ban|ban|1|mot|nhung|nguoi))?[^a-z]+${gender}(?![a-z])`,
    ).test(text);

  const wantsFemale = restricted('nu') || FEMALE_ONLY_PATTERNS.some((p) => text.includes(p));
  const wantsMale = restricted('nam') || MALE_ONLY_PATTERNS.some((p) => text.includes(p));

  // Câu nhắc tới cả hai giới nhưng không rõ ràng -> không lọc
  if (wantsFemale === wantsMale) return null;
  return wantsFemale ? 'female' : 'male';
};

/**
 * Đọc Ý ĐỊNH VỊ TRÍ bằng luật:
 *  - "gần/quanh/cách/bán kính/trong vòng/khu vực ..." => chế độ bán kính
 *  - "2km", "500m" (sau "cách/bán kính/trong vòng") => bán kính tường minh
 *  - Không có từ khoá => null (để chế độ phường sẵn có xử lý)
 *
 * Chỉ trả TÊN địa điểm + số km, KHÔNG trả toạ độ.
 */
export const extractLocationIntent = (
  query: string,
  landmarkHints: LandmarkHint[] = [],
): LocationIntent | null => {
  const normalized = normalizeText(query);
  const radius = parseRadiusKm(normalized);
  const proximity = hasProximityKeyword(normalized);

  if (!radius && !proximity) return null;

  return {
    text: landmarkHints[0]?.matched_term ?? null,
    radius_km: radius?.km ?? null,
    mode: 'radius',
  };
};

/**
 * Toàn bộ bộ lọc sinh bằng luật — dùng làm fallback khi không có LLM.
 * `landmarkHints` được truyền vào để biết phường gợi ý (không set ward_name cứng).
 */
export const extractFiltersByRules = (
  query: string,
  landmarkHints: LandmarkHint[] = [],
): SearchFilters => {
  const money = parseVietnameseMoney(query, true);
  const area = parseArea(query);
  const rooms = parseRoomCounts(query);

  const semanticParts: string[] = [];
  if (landmarkHints.length > 0) {
    semanticParts.push(landmarkHints.map((h) => `gần ${h.ward_name}`).join(', '));
  }
  const unmatched = extractUnmatchedTerms(query);
  if (unmatched.length > 0) semanticParts.push(unmatched.join(', '));

  return {
    price_max: money.max,
    price_min: money.min,
    area_min: area.min,
    area_max: area.max,
    bedrooms: rooms.bedrooms,
    bathrooms: rooms.bathrooms,
    // Rule-based KHÔNG đoán ward_name: chỉ đặt khi người dùng nêu đúng tên phường
    ward_name: null,
    district_name: null,
    amenities: extractAmenities(query),
    post_type: extractPostType(query),
    gender: extractGenderIntent(query),
    semantic_query: [query.trim(), ...semanticParts].join('. '),
    unmatched_terms: unmatched,
    location: extractLocationIntent(query, landmarkHints),
  };
};
