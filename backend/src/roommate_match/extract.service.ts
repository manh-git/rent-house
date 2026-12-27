/**
 * Trích xuất BỘ LỌC CỨNG cho tìm bạn ở ghép từ câu tiếng Việt (rule-based).
 *
 * Vì sao dùng luật thay vì LLM: các trường lọc ở đây rất hẹp và có mẫu câu rõ
 * ràng (giới tính, ngân sách, tuổi, khu vực). Luật cho kết quả tức thì (~1ms),
 * không phụ thuộc mạng/quota, và câu không khớp luật vẫn được xếp hạng bằng
 * vector nên không mất kết quả.
 *
 * Quan trọng: phần còn lại của câu KHÔNG bị bỏ đi — nó vào `semantic_query`
 * để embedding quyết định ("nuôi mèo", "sạch sẽ", "không hút thuốc"...).
 */
import {
  normalizeText,
  parseVietnameseMoney,
} from '../search/vn-extract.util.js';
import { allLandmarks, DISTRICT_DISPLAY, findLandmarkMatches } from '../search/landmark-map.js';
import { getWardCenters, getWards, resolveLocation } from '../search/ward-lookup.js';
import { resolveGeoIntent } from '../search/geo-resolver.js';
import { DEFAULT_RADIUS_KM, hasProximityKeyword, haversineKm, parseRadiusKm } from '../search/geo.util.js';
import type { ExtractionResult, Gender, RoommateFilters } from './types.js';

/**
 * Từ chỉ người thường đứng trước "nam" — KHÔNG cần thiết nữa sau khi đọc
 * trên bản giữ dấu, nhưng giữ lại làm tài liệu cho các cụm hay gặp.
 */
const GENDER_CONTEXT = 'ban|nguoi|tim|o cung|o ghep|ghep|can|cho|voi|la|minh';

/**
 * ĐÁNH DẤU các từ mà sau khi BỎ DẤU sẽ trùng với "nam" (giới tính nam).
 *
 * Vì sao cần: "năm" (year) và "nằm" (to lie) khi bỏ dấu đều thành "nam".
 * Nếu chỉ nhìn bản không dấu thì không phân biệt được:
 *     "sinh viên năm 3" -> "sinh vien nam 3"   (KHÔNG phải giới tính)
 *     "sinh viên nam"   -> "sinh vien nam"     (LÀ giới tính)
 *
 * Giải pháp: thay các từ mang dấu bằng token ASCII riêng TRƯỚC khi bỏ dấu.
 * Dùng lookbehind/lookahead theo lớp Unicode vì `\b` của JS không hiểu
 * ký tự có dấu ("nữ" coi "ữ" là ký tự không-phải-chữ nên `\bnữ\b` fail).
 */
const AMBIGUOUS_GENDER_TOKENS: Array<{ re: RegExp; token: string }> = [
  // "nữ" (female) — giữ tín hiệu nữ, không để mất khi bỏ dấu
  { re: /(?<![\p{L}\p{N}])nữ(?![\p{L}\p{N}])/gu, token: ' xxfemale ' },
  // "năm" (year) / "nằm" (lie) / "nắm" (grasp) / "nệm" (mattress)
  { re: /(?<![\p{L}\p{N}])(?:năm|nằm|nắm|nệm)(?![\p{L}\p{N}])/gu, token: ' xxnotnam ' },
];

/** Đánh dấu từ dễ nhầm TRƯỚC khi normalizeText bỏ dấu. */
const markAmbiguousGenderWords = (raw: string): string => {
  let text = raw.toLowerCase();
  for (const { re, token } of AMBIGUOUS_GENDER_TOKENS) text = text.replace(re, token);
  return text;
};

/**
 * Dò giới tính trên chuỗi ĐÃ đánh dấu + đã che địa danh (dạng không dấu).
 *
 * - `xxfemale` chỉ xuất hiện khi người dùng gõ "nữ" CÓ DẤU.
 * - `nu` là trường hợp gõ KHÔNG DẤU ("nu") — an toàn vì không từ nào khác là "nu".
 * - `nam` chỉ còn lại khi thật sự là "nam" ("năm"/"nằm" đã thành `xxnotnam`).
 */
const FEMALE_RE = /\b(?:xxfemale|nu|con gai|chi em|female)\b/;
const MALE_RE = /\b(?:nam|con trai|male)\b/;

/** Cụm thói quen/đặc điểm KHÔNG có cột trong DB → chỉ dùng cho hiển thị. */
const LIFESTYLE_HINTS: Array<{ key: string; re: RegExp }> = [
  { key: 'nuôi thú cưng', re: /\b(nuoi|co)\s+(cho|meo|thu cung|pet)\b|\bcho meo\b|\bthu cung\b/ },
  { key: 'không hút thuốc', re: /\b(khong|ko)\s+hut thuoc\b/ },
  { key: 'hút thuốc', re: /\bhut thuoc\b/ },
  { key: 'nấu ăn', re: /\bnau an\b|\bbep\b/ },
  { key: 'yên tĩnh', re: /\byen tinh\b|\byen lang\b/ },
  { key: 'sạch sẽ', re: /\bsach se\b|\bgon gang\b/ },
  { key: 'giờ giấc tự do', re: /\bgio (giac )?tu do\b/ },
  { key: 'sinh viên', re: /\bsinh vien\b/ },
  { key: 'người đi làm', re: /\bdi lam\b|\bnhan vien\b/ },
  { key: 'ở ghép', re: /\bo ghep\b|\bo cung\b|\bghep\b/ },
];

/** Bỏ các cụm địa danh khỏi câu trước khi dò giới tính (tránh "Nam Từ Liêm"). */
async function maskLocations(normalized: string): Promise<string> {
  let text = ` ${normalized} `;

  const districtKeys = DISTRICT_DISPLAY.map((d) => normalizeText(d.name)).sort(
    (a, b) => b.length - a.length,
  );
  for (const key of districtKeys) {
    if (key.length < 4) continue;
    text = text.split(` ${key} `).join(' ');
  }

  const wards = await getWards();
  const wardKeys = wards
    .map((w) => normalizeText(w.ward_name).replace(/^(phuong|xa)\s+/, ''))
    .filter((k) => k.length >= 4)
    .sort((a, b) => b.length - a.length);

  for (const key of wardKeys) {
    text = text.split(` ${key} `).join(' ');
  }

  // Tỉnh/thành và các cụm hành chính chung
  text = text
    .replace(/\b(ha noi|viet nam|tp\.?|thanh pho|quan|huyen|phuong|xa)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return ` ${text} `;
}

const detectGender = (masked: string): Gender | null => {
  const female = FEMALE_RE.test(masked);
  const male = MALE_RE.test(masked);
  if (female && male) return null; // câu nêu cả hai -> không lọc giới tính
  if (female) return 'female';
  if (male) return 'male';
  return null;
};

/**
 * Đọc khoảng tuổi: "18-25 tuổi", "từ 20 đến 30", "dưới 25 tuổi", "trên 20 tuổi".
 * Trả về null nếu không có.
 */
const MIN_AGE_QUALIFIERS = ['tren', 'tu ', 'toi thieu', 'tro len', 'it nhat'];
const MAX_AGE_QUALIFIERS = ['duoi', 'toi da', 'tro xuong', 'khong qua', 'be hon', 'nho hon'];

const parseAgeRange = (normalized: string): { min: number | null; max: number | null } => {
  const rangeRe = /(\d{1,2})\s*(?:-|~|den|toi)\s*(\d{1,2})\s*tuoi/;
  const range = rangeRe.exec(normalized);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (a >= 16 && b <= 80) return { min: Math.min(a, b), max: Math.max(a, b) };
  }

  const singleRe = /(\d{1,2})\s*tuoi/;
  const single = singleRe.exec(normalized);
  if (!single) return { min: null, max: null };

  const age = Number(single[1]);
  if (!Number.isFinite(age) || age < 16 || age > 80) return { min: null, max: null };

  const before = normalized.slice(Math.max(0, (single.index ?? 0) - 20), single.index ?? 0);
  if (MAX_AGE_QUALIFIERS.some((q) => before.includes(q))) return { min: null, max: age };
  if (MIN_AGE_QUALIFIERS.some((q) => before.includes(q))) return { min: age, max: null };

  // "sinh viên 20 tuổi" -> hiểu là tuổi của người muốn ở ghép
  return { min: age, max: age };
};

const extractLifestyleTerms = (normalized: string): string[] => {
  const terms: string[] = [];
  for (const { key, re } of LIFESTYLE_HINTS) {
    if (re.test(normalized) && !terms.includes(key)) terms.push(key);
  }
  return terms;
};

/**
 * Trích xuất bộ lọc từ câu người dùng.
 * Không bao giờ ném lỗi: lỗi DB khi resolve vị trí sẽ được bỏ qua.
 */
export const extractRoommateFilters = async (rawQuery: string): Promise<ExtractionResult> => {
  const started = Date.now();
  const notes: string[] = [];
  const normalized = normalizeText(rawQuery);

  // Giới tính phải đọc trên bản CÓ đánh dấu từ dễ nhầm ("năm" vs "nam")
  const marked = normalizeText(markAmbiguousGenderWords(rawQuery));
  const masked = await maskLocations(marked);

  // ── Giới tính ──
  const gender = detectGender(masked);
  if (gender) notes.push(`Giới tính ưu tiên: ${gender}`);

  // ── Ngân sách (dùng chung bộ đọc số tiếng Việt của tìm phòng) ──
  const money = parseVietnameseMoney(normalized);
  if (money.max !== null) notes.push(`Ngân sách tối đa: ${money.max}`);
  if (money.min !== null) notes.push(`Ngân sách tối thiểu: ${money.min}`);

  // ── Tuổi ──
  const age = parseAgeRange(normalized);
  if (age.min !== null || age.max !== null) {
    notes.push(`Tuổi: ${age.min ?? '?'}..${age.max ?? '?'}`);
  }

  // ── Vị trí (chỉ lọc CỨNG khi nêu rõ "phường X" / "quận X") ──
  let ward_name: string | null = null;
  let district_name: string | null = null;
  let ward_ids: number[] | null = null;
  let ward_id: number | null = null;
  const radiusKm = parseRadiusKm(normalized)?.km ?? null;
  const radiusRequested = radiusKm !== null || hasProximityKeyword(normalized);
  const studentOnly = /\bsinh\s+vien\b/.test(normalized);
  const workerOnly = !studentOnly &&
    /\b(?:di\s+lam|nhan\s+vien\s+van\s+phong|dan\s+van\s+phong|nguoi\s+dang\s+lam\s+viec)\b/.test(normalized) &&
    !/\b(?:khong|chua)\s+di\s+lam\b/.test(normalized);
  const schoolQuery = ` ${normalized.replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const school = studentOnly && !radiusRequested
    ? allLandmarks()
        .filter((entry) => entry.kind === 'university')
        .flatMap((entry) => entry.keys.map((alias) => ({ entry, alias })))
        .sort((a, b) => b.alias.length - a.alias.length)
        .find(({ alias }) => schoolQuery.includes(` ${alias} `))?.entry
    : undefined;
  let university: ExtractionResult['university'] = null;
  let geo: ExtractionResult['geo'] = null;
  let locationWarning: string | null = null;

  try {
    if (school) {
      university = { name: school.name, aliases: school.keys, nearbyWardIds: [], radiusKm: DEFAULT_RADIUS_KM };
      university.nearbyWardIds = (await getWardCenters())
        .filter((ward) => haversineKm(school, ward) <= DEFAULT_RADIUS_KM)
        .map((ward) => ward.ward_id);
    } else if (radiusRequested) {
      const { hints, maskedQuery } = findLandmarkMatches(normalized);
      const resolved = await resolveGeoIntent(
        { text: null, radius_km: radiusKm, mode: 'radius' },
        normalized, hints, maskedQuery,
      );
      ward_ids = [];
      if (resolved.geo) {
        const { center, radius_km } = resolved.geo;
        const wards = await getWardCenters();
        ward_ids = wards
          .filter((ward) => haversineKm(center, ward) <= radius_km)
          .map((ward) => ward.ward_id);
        geo = { center_name: center.name, radius_km };
      } else {
        locationWarning = 'Không xác định được địa điểm. Hãy thử nhập tên địa danh cụ thể hơn.';
      }
    } else {
      const location = await resolveLocation(normalized);
      ward_name = location.ward_name;
      district_name = location.district_name;
      ward_ids = location.ward_ids;
      ward_id = location.ward_id;
      if (ward_name) notes.push(`Phường: ${ward_name}`);
      else if (district_name) notes.push(`Quận/huyện: ${district_name}`);
    }
  } catch (err) {
    if (radiusRequested) {
      ward_ids = [];
      locationWarning = 'Chưa thể tra cứu vị trí. Vui lòng thử lại.';
    }
    notes.push(
      `Không resolve được vị trí: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const unmatched_terms = extractLifestyleTerms(normalized);

  const filters: RoommateFilters = {
    gender,
    /**
     * Mặc định: nếu người tìm nêu giới tính thì hồ sơ phải chấp nhận giới tính đó.
     * (Ví dụ "tìm bạn nữ ở ghép" -> hồ sơ phải là nữ và không loại trừ nữ.)
     */
    accepts_gender: gender,
    budget_max: money.max,
    budget_min: money.min,
    ...(money.minExclusive ? { budget_min_exclusive: true } : {}),
    age_min: age.min,
    age_max: age.max,
    ward_name,
    district_name,
    semantic_query: rawQuery.trim() || null,
    unmatched_terms,
  };

  return { filters, ward_ids, geo, radiusRequested, locationWarning, studentOnly, workerOnly, university, notes, took_ms: Date.now() - started };
};
