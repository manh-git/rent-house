/**
 * Controller cho endpoint tìm kiếm hybrid.
 *
 * `GET /search?q=...&limit=10`
 *
 * Response luôn kèm bộ lọc đã hiểu được để:
 *  - Hiển thị lên UI ("Đang tìm: dưới 3 triệu, có gác xép")
 *  - Debug khi kết quả sai
 */
import { Request, Response } from 'express';
import { extractFilters } from './filters.service.js';
import { hybridSearch } from './hybrid-search.service.js';
import { embeddingServiceHealth } from './embedding.client.js';
import { embeddingIndexStats } from './post-embedding.service.js';
import { getLlmCooldown, isLlmAvailable, isLlmConfigured } from './llm-filter.service.js';
import {
  AREA_MAX_SANE,
  AREA_MIN_SANE,
  PRICE_MAX_SANE,
  PRICE_MIN_SANE,
  ROOM_MAX_SANE,
  ROOM_MIN_SANE,
} from './filter.schema.js';
import {
  AMENITY_KEYS,
  type AmenityKey,
  type RelaxationInfo,
  type SearchFilters,
} from './types.js';

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
};

const readWeight = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 0), 1);
};

/** Đọc số từ query string; null nếu không có/không hợp lệ. */
const readNumber = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

/** Đọc tiện ích từ query: `amenities=has_wifi,furnished` hoặc `has_wifi=true`. */
const readAmenities = (query: Record<string, unknown>): AmenityKey[] => {
  const allowed = new Set<string>(AMENITY_KEYS);
  const found = new Set<AmenityKey>();

  const raw = query.amenities;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  for (const item of list) {
    const key = String(item).trim();
    if (allowed.has(key)) found.add(key as AmenityKey);
  }

  for (const key of AMENITY_KEYS) {
    const flag = query[key];
    if (flag === true || flag === 'true' || flag === '1') found.add(key);
  }

  return [...found];
};

/** null = không ràng buộc; nếu cả hai có thì lấy điều kiện CHẶT hơn. */
const intersectMax = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);
const intersectMin = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);

/** Kẹp tham số tường minh về khoảng hợp lý (giống bộ lọc trích xuất). */
const clampRange = (value: number | null, min: number, max: number): number | null => {
  if (value === null) return null;
  return Math.min(Math.max(value, min), max);
};

/** Bộ lọc trả về client (bỏ các trường nội bộ). */
const serializeFilters = (filters: SearchFilters) => ({
  price_max: filters.price_max,
  price_min: filters.price_min,
  area_min: filters.area_min,
  area_max: filters.area_max,
  bedrooms: filters.bedrooms,
  bathrooms: filters.bathrooms,
  ward_name: filters.ward_name,
  district_name: filters.district_name,
  amenities: filters.amenities,
  post_type: filters.post_type,
  gender: filters.gender,
  semantic_query: filters.semantic_query,
  unmatched_terms: filters.unmatched_terms,
  location: filters.location,
});

export const search = async (req: Request, res: Response) => {
  const started = Date.now();

  try {
    const q = String((req.query as any).q ?? (req.query as any).query ?? '').trim();
    const limit = clampInt((req.query as any).limit, 10, 1, 50);
    const offset = clampInt((req.query as any).offset, 0, 0, 500);

    if (q.length < 2) {
      return res.status(400).json({
        code: 400,
        message: 'Thiếu tham số q (câu tìm kiếm, tối thiểu 2 ký tự).',
      });
    }

    // 1) Trích xuất bộ lọc (LLM hoặc rule-based, không bao giờ ném lỗi)
    const extraction = await extractFilters(q);
    const wardHint = extraction.landmark_hints[0] ?? null;

    // 1b) Bộ lọc tường minh từ UI (nếu có) — áp dụng SAU khi trích xuất,
    //     lấy điều kiện chặt hơn để không mâu thuẫn với câu chữ.
    const explicitAmenities = readAmenities(req.query as Record<string, unknown>);
    const explicit = {
      price_max: clampRange(readNumber((req.query as any).price_max), PRICE_MIN_SANE, PRICE_MAX_SANE),
      price_min: clampRange(readNumber((req.query as any).price_min), PRICE_MIN_SANE, PRICE_MAX_SANE),
      area_min: clampRange(readNumber((req.query as any).area_min), AREA_MIN_SANE, AREA_MAX_SANE),
      area_max: clampRange(readNumber((req.query as any).area_max), AREA_MIN_SANE, AREA_MAX_SANE),
      bedrooms: clampRange(readNumber((req.query as any).bedrooms), ROOM_MIN_SANE, ROOM_MAX_SANE),
      bathrooms: clampRange(readNumber((req.query as any).bathrooms), ROOM_MIN_SANE, ROOM_MAX_SANE),
    };

    const filters: SearchFilters = {
      ...extraction.filters,
      price_max: intersectMax(extraction.filters.price_max, explicit.price_max),
      price_min: intersectMin(extraction.filters.price_min, explicit.price_min),
      area_min: intersectMin(extraction.filters.area_min, explicit.area_min),
      area_max: intersectMax(extraction.filters.area_max, explicit.area_max),
      bedrooms: intersectMin(extraction.filters.bedrooms, explicit.bedrooms),
      bathrooms: intersectMin(extraction.filters.bathrooms, explicit.bathrooms),
      amenities: Array.from(
        new Set<AmenityKey>([...extraction.filters.amenities, ...explicitAmenities]),
      ),
    };

    // 2) Trọng số xếp hạng: chỉ hỏi vị trí -> ưu tiên khoảng cách
    const distanceWeight = extraction.location_only
      ? readWeight(process.env.SEARCH_GEO_LOCATION_ONLY_WEIGHT, 0.6)
      : readWeight(process.env.SEARCH_GEO_DISTANCE_WEIGHT, 0.2);

    // 3) Tìm kiếm hybrid (lọc SQL + vector + khoảng cách)
    const result = await hybridSearch({
      filters: {
        ...filters,
        ward_id: wardHint?.ward_id ?? null,
        ward_ids: extraction.ward_ids,
      },
      originalQuery: q,
      wardHintId: wardHint?.ward_id ?? null,
      geo: extraction.geo
        ? {
            lat: extraction.geo.center.lat,
            lng: extraction.geo.center.lng,
            radiusKm: extraction.geo.radius_km,
          }
        : null,
      distanceWeight,
      limit,
      offset,
    });

    const warnings = [...result.warnings];
    if (result.hits.length === 0) {
      warnings.push('Không tìm thấy tin phù hợp kể cả sau khi nới điều kiện. Thử bỏ bớt yêu cầu.');
    }

    const locationMode = extraction.filters.location?.mode ?? null;
    if (!extraction.geo && locationMode === 'radius') {
      warnings.push(
        'Không tra được địa danh trong bảng tra nên chưa lọc theo bán kính — ' +
          'kết quả xếp hạng theo nội dung. Thử tên địa danh khác (ví dụ: Bách Khoa, Hồ Gươm, Mỹ Đình).',
      );
    }

    const radiusRelaxed: RelaxationInfo[] = result.relaxed.filter(
      (r) => r.field === 'radius_km',
    );

    return res.json({
      code: 1000,
      query: q,
      filters: serializeFilters(filters),
      geo: {
        mode: extraction.geo_mode,
        center: extraction.geo
          ? {
              name: extraction.geo.center.name,
              lat: extraction.geo.center.lat,
              lng: extraction.geo.center.lng,
              kind: extraction.geo.center.kind,
              ward_name: extraction.geo.center.ward_name,
            }
          : null,
        radius_km: extraction.geo?.radius_km ?? null,
        radius_source: extraction.geo?.radius_source ?? null,
        distance_weight: extraction.geo ? distanceWeight : null,
        relaxed: radiusRelaxed,
      },
      extraction: {
        source: extraction.source,
        notes: extraction.notes,
        landmark_hints: extraction.landmark_hints,
        ward_ids: extraction.ward_ids,
        location_only: extraction.location_only,
        took_ms: extraction.took_ms,
      },
      meta: {
        total: result.hits.length,
        limit,
        offset,
        vector_used: result.vectorUsed,
        embedding_ms: result.embeddingMs,
        db_ms: result.dbMs,
        took_ms: Date.now() - started,
        relaxed: result.relaxed,
        warnings,
      },
      data: result.hits,
    });
  } catch (err: any) {
    console.error('[search] Lỗi:', err);
    return res.status(500).json({
      code: 500,
      message: err?.message || 'Tìm kiếm thất bại!',
    });
  }
};

/** Kiểm tra tình trạng các thành phần (LLM, embedding service, DB). */
export const searchHealth = async (_req: Request, res: Response) => {
  const embedding = await embeddingServiceHealth();
  const cooldown = getLlmCooldown();

  let index: Awaited<ReturnType<typeof embeddingIndexStats>> | null = null;
  try {
    index = await embeddingIndexStats();
  } catch {
    // DB lỗi thì bỏ qua, không làm hỏng health check
  }

  return res.json({
    code: 1000,
    llm: {
      configured: isLlmConfigured(),
      available: isLlmAvailable(),
      model: process.env.LLM_MODEL ?? null,
      base_url: process.env.LLM_BASE_URL ?? null,
      cooldown_active: cooldown.active,
      cooldown_remaining_ms: cooldown.remaining_ms,
      last_error: cooldown.reason,
    },
    embedding,
    embedding_index: index,
  });
};
