/**
 * Tầng điều phối: sinh bộ lọc từ câu hỏi người dùng.
 *
 * Thứ tự:
 *  1. Tìm địa danh (landmark) -> gợi ý MỀM + che câu để không khớp nhầm tên phường.
 *  2. Trích xuất bằng LUẬT (luôn chạy — làm fallback và làm hậu kiểm).
 *  3. Resolve phường/quận từ DB (chống bịa).
 *  4. Nếu có LLM: gọi structured output, validate zod.
 *  5. Ghép + hiệu chỉnh: số liệu LLM thiếu thì lấy của luật; vị trí thì tin DB.
 *
 * Không bao giờ ném lỗi ra ngoài: LLM hỏng vẫn có bộ lọc rule-based.
 */
import {
  DISTRICT_DISPLAY,
  findLandmarkMatches,
} from './landmark-map.js';
import {
  extractFiltersWithLlm,
  getLlmCooldown,
  isLlmAvailable,
  isLlmConfigured,
} from './llm-filter.service.js';
import {
  extractFiltersByRules,
  extractGenderIntent,
  normalizeText,
} from './vn-extract.util.js';
import { extractLocationPhrases, isLocationOnlyQuery, resolveGeoIntent } from './geo-resolver.js';
import { getWards, resolveLocation, type ResolvedLocation } from './ward-lookup.js';
import type {
  AmenityKey,
  ExtractionResult,
  ExtractionSource,
  LocationIntent,
  SearchFilters,
} from './types.js';

/** Ghép danh sách không trùng. */
const union = <T>(a: T[], b: T[]): T[] => Array.from(new Set([...a, ...b]));

/**
 * Gộp các cụm "không có cột" mà bỏ trùng theo dạng không dấu.
 * LLM hay trả cả "gác xép" lẫn "gac xep" cho cùng một khái niệm →
 * giữ bản CÓ DẤU (dễ đọc khi hiển thị lên UI) và bỏ bản không dấu.
 */
const mergeUnmatched = (a: string[], b: string[]): string[] => {
  const byKey = new Map<string, string>();

  const add = (term: string) => {
    const trimmed = term.trim();
    if (!trimmed || trimmed.length > 60) return;

    const key = normalizeText(trimmed).replace(/[^a-z0-9]/g, '');
    if (!key) return;

    const existing = byKey.get(key);
    // Giữ bản có dấu: nếu bản mới có dấu còn bản cũ thì không → thay thế
    if (!existing) {
      byKey.set(key, trimmed);
      return;
    }
    const existingHasDiacritics = existing !== normalizeText(existing).replace(/đ/g, 'd');
    const newHasDiacritics = trimmed !== normalizeText(trimmed).replace(/đ/g, 'd');
    if (!existingHasDiacritics && newHasDiacritics) byKey.set(key, trimmed);
  };

  a.forEach(add);
  b.forEach(add);

  // Loại cụm bị bao bởi cụm khác: "nuôi mèo" ⊂ "cho nuôi mèo" → bỏ "nuôi mèo"
  const keys = [...byKey.keys()];
  const kept = keys.filter(
    (key) => !keys.some((other) => other !== key && other.includes(key)),
  );

  return kept.map((k) => byKey.get(k)!).slice(0, 10);
};

/**
 * LLM hay hiểu "phòng 25m2" thành area_min = area_max = 25 (khớp chính xác).
 * Thực tế người dùng muốn "khoảng/tối thiểu 25m2" → bỏ area_max.
 */
const collapseExactRange = (filters: SearchFilters, notes: string[]): SearchFilters => {
  let { area_min, area_max } = filters;


  if (area_min !== null && area_max !== null && area_min === area_max) {
    area_max = null;
    notes.push(`Diện tích ${area_min}m² vừa là min vừa là max → hiểu là diện tích tối thiểu`);
  }

  return { ...filters, area_min, area_max };
};

const pickNumber = (primary: number | null, secondary: number | null): number | null =>
  primary !== null ? primary : secondary;

/**
 * Gộp ý định vị trí.
 *
 * Nguyên tắc: LUẬT thắng về số bán kính (parser quy tắc đọc "3-5km",
 * "500m" chính xác hơn LLM); LLM chỉ lấp chỗ luật chưa hiểu (câu phức tạp).
 * Cả hai đều chỉ chứa TÊN địa điểm, không có toạ độ.
 */
const mergeLocation = (
  llm: LocationIntent | null,
  rules: LocationIntent | null,
  notes: string[],
): LocationIntent | null => {
  if (!rules) return llm;
  if (!llm) return rules;

  const radius = rules.radius_km ?? llm.radius_km;
  const text = rules.text ?? llm.text;

  let mode: LocationIntent['mode'] = rules.mode ?? llm.mode;
  if (rules.mode === 'radius') mode = 'radius';

  if (rules.radius_km !== null && llm.radius_km !== null && rules.radius_km !== llm.radius_km) {
    notes.push(
      `Bán kính LLM trả ${llm.radius_km} km khác luật đọc được ${rules.radius_km} km — dùng của luật`,
    );
  }

  if (llm.text && rules.text && normalizeText(llm.text) !== normalizeText(rules.text)) {
    notes.push(`Tên địa điểm LLM trả "${llm.text}" khác luật "${rules.text}" — dùng của luật`);
  }

  if (!text && radius === null && mode === null) return null;
  return { text, radius_km: radius, mode };
};

const EMPTY_LOCATION_INTENT: LocationIntent = { text: null, radius_km: null, mode: null };

/**
 * Hiệu chỉnh bộ lọc LLM bằng kết quả rule-based + dữ liệu DB.
 * Trả về cờ `corrected` để biết đã phải sửa gì.
 */
const mergeFilters = (
  llm: SearchFilters | null,
  rules: SearchFilters,
  location: ResolvedLocation,
  validWardNames: Set<string>,
  notes: string[],
): { filters: SearchFilters; corrected: boolean } => {
  if (!llm) {
    return {
      filters: {
        ...rules,
        // Vị trí đã resolve từ DB là nguồn tin cậy
        ward_name: location.ward_name,
        district_name: location.district_name,
        location: rules.location,
      },
      corrected: false,
    };
  }

  let corrected = false;

  // ── Số liệu: LLM thiếu thì lấy của luật ──
  const hasRulePrice = rules.price_min !== null || rules.price_max !== null;
  const priceMax = hasRulePrice ? rules.price_max : llm.price_max;
  const priceMin = hasRulePrice ? rules.price_min : llm.price_min;
  const areaMin = pickNumber(llm.area_min, rules.area_min);
  const areaMax = pickNumber(llm.area_max, rules.area_max);
  const bedrooms = pickNumber(llm.bedrooms, rules.bedrooms);
  const bathrooms = pickNumber(llm.bathrooms, rules.bathrooms);

  if (llm.price_max === null && rules.price_max !== null) corrected = true;
  if (llm.price_min === null && rules.price_min !== null) corrected = true;
  if (llm.area_min === null && rules.area_min !== null) corrected = true;
  if (llm.area_max === null && rules.area_max !== null) corrected = true;
  if (llm.bedrooms === null && rules.bedrooms !== null) corrected = true;
  if (llm.bathrooms === null && rules.bathrooms !== null) corrected = true;

  // ── Vị trí: tin DB hơn LLM ──
  let wardName = location.ward_name;
  let districtName = location.district_name;

  if (!wardName && llm.ward_name) {
    // Chỉ chấp nhận nếu đúng là phường có trong DB (không bịa)
    if (validWardNames.has(llm.ward_name)) {
      wardName = llm.ward_name;
    } else {
      notes.push(`Bỏ ward_name LLM trả về vì không có trong DB: "${llm.ward_name}"`);
      corrected = true;
    }
  }

  if (!districtName && llm.district_name) {
    const known = DISTRICT_DISPLAY.some(
      (d) => normalizeText(d.name) === normalizeText(llm.district_name ?? ''),
    );
    if (known) districtName = llm.district_name;
    else {
      notes.push(`Bỏ district_name LLM trả về vì không có trong bảng tra: "${llm.district_name}"`);
      corrected = true;
    }
  }

  // ── Tiện ích: hợp của cả hai (luật bắt được cả khi LLM bỏ sót) ──
  const amenities = union<AmenityKey>(llm.amenities, rules.amenities);
  if (amenities.length !== llm.amenities.length) corrected = true;

  // ── Giới tính: luật quyết định (LLM hay bỏ sót/lẫn vào unmatched) ──
  const gender = rules.gender ?? llm.gender ?? null;
  if (!llm.gender && rules.gender) corrected = true;

  // Cụm giới tính đã được xử lý -> không báo "không lọc được" nữa
  const dropGenderTerms = (terms: string[]) =>
    terms.filter((term) => extractGenderIntent(term) === null);

  const unmatched = dropGenderTerms(mergeUnmatched(llm.unmatched_terms, rules.unmatched_terms));

  const semantic = (llm.semantic_query ?? '').trim();

  const mergedLocation = mergeLocation(llm.location, rules.location, notes);
  if (!llm.location && rules.location) corrected = true;

  return {
    filters: {
      price_max: priceMax,
      price_min: priceMin,
      area_min: areaMin,
      area_max: areaMax,
      bedrooms,
      bathrooms,
      ward_name: wardName,
      district_name: districtName,
      amenities,
      post_type: llm.post_type ?? rules.post_type,
      gender,
      semantic_query: [...new Set([rules.semantic_query, semantic].filter(Boolean))].join('. '),
      unmatched_terms: unmatched,
      location: mergedLocation,
    },
    corrected,
  };
};

/**
 * Cache kết quả trích xuất theo câu hỏi.
 *
 * LLM mất ~1.0–1.6s mỗi lần gọi, trong khi cùng một câu hỏi thường được lặp lại
 * (gõ lại, phân trang, F5). Cache theo dạng đã chuẩn hoá + TTL để tránh trả
 * kết quả cũ quá lâu.
 */
const CACHE_TTL_MS = Number(process.env.SEARCH_FILTER_CACHE_TTL_MS ?? 10 * 60 * 1000);
const CACHE_LIMIT = Number(process.env.SEARCH_FILTER_CACHE_LIMIT ?? 300);

interface CachedExtraction {
  at: number;
  value: ExtractionResult;
}

const extractionCache = new Map<string, CachedExtraction>();

const cacheGet = (key: string): ExtractionResult | null => {
  const hit = extractionCache.get(key);
  if (!hit) return null;

  if (Date.now() - hit.at > CACHE_TTL_MS) {
    extractionCache.delete(key);
    return null;
  }

  // Làm mới vị trí trong Map để giữ lại các mục hay dùng (LRU đơn giản)
  extractionCache.delete(key);
  extractionCache.set(key, hit);

  return { ...hit.value, took_ms: 0, notes: [...hit.value.notes, 'Lấy từ cache'] };
};

const cacheSet = (key: string, value: ExtractionResult): void => {
  if (extractionCache.size >= CACHE_LIMIT) {
    const oldest = extractionCache.keys().next().value;
    if (oldest !== undefined) extractionCache.delete(oldest);
  }
  extractionCache.set(key, { at: Date.now(), value });
};

/** Xoá cache (dùng cho test). */
export const __clearExtractionCache = (): void => {
  extractionCache.clear();
};

/**
 * Trích xuất bộ lọc từ câu hỏi. Không ném lỗi.
 *
 * @param options.useLlm=false để chạy thuần rule-based (dùng cho test tất định
 *        và cho môi trường không có LLM).
 */
export interface ExtractOptions {
  useLlm?: boolean;
}

export const extractFilters = async (
  query: string,
  options: ExtractOptions = {},
): Promise<ExtractionResult> => {
  const started = Date.now();
  const notes: string[] = [];
  const allowLlm = options.useLlm !== false;

  const normalized = normalizeText(query);

  const cacheKey = allowLlm ? normalized : `rules:${normalized}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  // 1) Địa danh -> gợi ý mềm + câu đã che
  const { hints, maskedQuery } = findLandmarkMatches(normalized);

  // 2) Luật (luôn chạy)
  const rulesFilters = extractFiltersByRules(query, hints);

  // 3) Vị trí từ DB
  let location: ResolvedLocation = {
    ward_name: null,
    ward_id: null,
    district_name: null,
    ward_ids: null,
  };
  let validWardNames = new Set<string>();

  try {
    location = await resolveLocation(maskedQuery);
    const wards = await getWards();
    validWardNames = new Set(wards.map((w) => w.ward_name));
  } catch (err) {
    notes.push(`Không đọc được bảng Wards: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 4) LLM (nếu cấu hình)
  let llmFilters: SearchFilters | null = null;
  let source: ExtractionSource = 'rules';

  if (allowLlm && isLlmAvailable()) {
    try {
      const wards = await getWards();
      llmFilters = await extractFiltersWithLlm(
        query,
        wards.map((w) => w.ward_name),
        DISTRICT_DISPLAY.map((d) => d.name),
      );
      source = 'llm';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notes.push(`LLM lỗi, chuyển sang rule-based: ${msg}`);
    }
  } else if (allowLlm && isLlmConfigured()) {
    const cd = getLlmCooldown();
    notes.push(
      `LLM đang tạm nghỉ còn ${Math.ceil(cd.remaining_ms / 1000)}s (hết quota/quá tải) ` +
        '— dùng rule-based',
    );
  } else if (allowLlm) {
    notes.push('Chưa cấu hình LLM (LLM_API_KEY/LLM_BASE_URL) — đang dùng rule-based');
  } else {
    notes.push('Chạy rule-based theo yêu cầu (useLlm=false)');
  }

  // 5) Ghép + hiệu chỉnh
  const { filters: merged, corrected } = mergeFilters(
    llmFilters,
    rulesFilters,
    location,
    validWardNames,
    notes,
  );

  const filters = collapseExactRange(merged, notes);

  if (llmFilters && (corrected || notes.length > 0)) source = 'llm+correction';

  // 6) Resolve vị trí bán kính — TOẠ ĐỘ CHỈ LẤY TỪ BẢNG TRA, không từ LLM
  const locationIntent = filters.location ?? EMPTY_LOCATION_INTENT;
  let geo = null as ExtractionResult['geo'];
  let geoMode: ExtractionResult['geo_mode'] = 'none';

  try {
    const resolvedGeo = await resolveGeoIntent(
      locationIntent,
      normalized,
      hints,
      maskedQuery,
    );
    notes.push(...resolvedGeo.notes);

    geo = resolvedGeo.geo;

    if (resolvedGeo.unmatched_text) {
      filters.unmatched_terms = mergeUnmatched(filters.unmatched_terms, [
        resolvedGeo.unmatched_text,
      ]);
    }

    const resolved = geo;
    if (resolved) {
      geoMode = 'radius';
      notes.push(
        `Bán kính ${resolved.radius_km} km quanh ${resolved.center.name} ` +
          `(${resolved.radius_source === 'explicit' ? 'người dùng nêu' : 'mặc định'})`,
      );

      // "gần trường" / "gần bệnh viện" đã được thoả mãn bởi tâm bán kính
      // (ví dụ "gần trường đại học Bách Khoa") -> không báo thiếu nữa.
      const hintKind = hints.find((h) => h.name === resolved.center.name)?.kind ?? null;
      const satisfied: Record<string, string> = {
        'gan truong': 'university',
        'gan benh vien': 'hospital',
        'gan cho': 'market',
      };
      filters.unmatched_terms = filters.unmatched_terms.filter((term) => {
        const key = normalizeText(term);
        const requiredKind = satisfied[key];
        return !(requiredKind && requiredKind === hintKind);
      });
    } else if (locationIntent.mode === 'radius') {
      // Người dùng muốn tìm quanh một địa danh nhưng bảng tra không có
      // -> KHÔNG lọc phường (dễ lọc chết) và KHÔNG lọc bán kính.
      geoMode = 'none';
      notes.push('Không có toạ độ cho địa danh đã nêu — bỏ lọc vị trí');
    }
  } catch (err) {
    notes.push(
      `Không resolve được vị trí: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 7) Chuyển ward_name/district_name -> ward_ids để lọc cứng
  //    Chế độ bán kính KHÔNG lọc cứng theo phường (khoảng cách đã chính xác hơn).
  let wardIds: number[] | null = geoMode === 'radius' ? null : location.ward_ids;

  if (geoMode === 'none' && locationIntent.mode === 'radius') {
    wardIds = null;
  }

  if (!wardIds && geoMode !== 'radius' && (filters.ward_name || filters.district_name)) {
    try {
      wardIds = await resolveWardIds(filters);
    } catch {
      wardIds = null;
    }
  }

  if (!geo && geoMode === 'none' && wardIds && wardIds.length > 0) {
    geoMode = 'ward';
  }

  // 8) Câu chỉ hỏi vị trí? -> xếp hạng ưu tiên khoảng cách
  const locationTerms = [
    ...(geo ? [geo.matched_text] : []),
    ...hints.map((h) => h.matched_term),
    ...extractLocationPhrases(normalized),
  ];
  const locationOnly = geo !== null && isLocationOnlyQuery(normalized, locationTerms);

  const result: ExtractionResult = {
    filters,
    source,
    notes,
    landmark_hints: hints,
    ward_ids: wardIds,
    geo,
    geo_mode: geoMode,
    location_only: locationOnly,
    took_ms: Date.now() - started,
  };

  cacheSet(cacheKey, result);

  return result;
};

/** Resolve ward_name/district_name -> ward_ids để lọc cứng. */
export const resolveWardIds = async (filters: SearchFilters): Promise<number[] | null> => {
  const normalizedWard = filters.ward_name ? normalizeText(filters.ward_name) : '';
  const normalizedDistrict = filters.district_name ? normalizeText(filters.district_name) : '';

  const pseudoQuery = [
    filters.ward_name ? `phuong ${normalizedWard.replace(/^phuong\s+|^xa\s+/, '')}` : '',
    filters.district_name ? `quan ${normalizedDistrict}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!pseudoQuery) return null;

  const resolved = await resolveLocation(pseudoQuery);
  return resolved.ward_ids;
};
