/**
 * Tìm kiếm HYBRID: lọc SQL trước (gồm cả bán kính), xếp hạng vector + khoảng cách sau.
 *
 * Luồng:
 *  1. Nhận bộ lọc đã trích xuất + tâm/bán kính đã resolve từ bảng tra.
 *  2. Lấy vector câu hỏi từ embedding service.
 *  3. Chạy SQL:
 *       - hộp bao nhanh (BETWEEN lat/lng) + haversine <= bán kính
 *       - các bộ lọc cứng khác (giá, diện tích, tiện ích, phường)
 *       - xếp hạng: w_vector * similarity + w_distance * (1 - km / bán kính)
 *  4. Rỗng? -> nới giá ×1.15 -> ×1.30 -> bán kính ×1.5 -> bỏ tiện ích -> bỏ giới tính -> bỏ vị trí.
 *  5. Không có vector -> xếp hạng lexical (pg_trgm) + khoảng cách, không chết.
 *
 * Dùng CTE MATERIALIZED để vector so sánh trên ĐÚNG tập đã lọc (tránh chỉ mục
 * HNSW trả thiếu kết quả khi có WHERE).
 *
 * Toàn bộ giá trị người dùng đều đi qua Prisma.sql => tham số hoá, không nối chuỗi.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { embedQuery, toVectorLiteral } from './embedding.client.js';
import { formatDistance, relaxRadiusKm } from './geo.util.js';
import { FEMALE_ONLY_PATTERNS, MALE_ONLY_PATTERNS, normalizeText } from './vn-extract.util.js';
import type {
  GeoFilter,
  GeoSource,
  RelaxationInfo,
  ResolvedFilters,
  SearchFilters,
  SearchHit,
} from './types.js';

const prisma = new PrismaClient();

/** Trọng số cộng thêm cho phường gợi ý từ địa danh (càng lớn càng ưu tiên). */
const WARD_BOOST = Number(process.env.SEARCH_WARD_BOOST ?? 0.05);

/** Hệ số nới giá khi không có kết quả. */
const RELAX_PRICE_STEPS = [1.15, 1.3];

interface RawRow {
  post_id: number;
  title: string | null;
  price: number | string | null;
  ward_name: string | null;
  address_detail: string | null;
  area_size: number | string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  has_ai_images: boolean;
  thumbnail: string | null;
  geo_source: string | null;
  km: number | string | null;
  distance: number | string | null;
  lexical_score: number | string | null;
}

const toNumber = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const toGeoSource = (value: unknown): GeoSource | null =>
  value === 'exact' || value === 'ward_centroid' ? value : null;

// ─────────────────────────────────────────────────────────────────────────────
// WHERE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Biểu thức khoảng cách haversine (km) từ toạ độ của tin tới tâm.
 * `ad` là alias của bảng Addresses.
 */
const haversineSql = (center: GeoFilter): Prisma.Sql => Prisma.sql`
  6371 * 2 * ASIN(SQRT(
    POWER(SIN(RADIANS(ad."lat"::float8 - ${center.lat}) / 2), 2) +
    COS(RADIANS(${center.lat})) * COS(RADIANS(ad."lat"::float8)) *
    POWER(SIN(RADIANS(ad."lng"::float8 - ${center.lng}) / 2), 2)
  ))
`;

/** Sinh mệnh đề WHERE từ bộ lọc — chỉ thêm điều kiện có giá trị. */
const buildWhere = (
  filters: SearchFilters,
  wardIds: number[] | null,
  geo: GeoFilter | null,
  capacityMatch: Prisma.Sql,
): Prisma.Sql => {
  const conditions: Prisma.Sql[] = [capacityMatch];

  const effectivePrice = Prisma.sql`COALESCE(r."discount_price", r."original_price")`;

  if (filters.price_max !== null) {
    conditions.push(Prisma.sql`${effectivePrice} <= ${filters.price_max}`);
  }
  if (filters.price_min !== null) {
    conditions.push(Prisma.sql`${effectivePrice} >= ${filters.price_min}`);
  }
  if (filters.area_min !== null) {
    conditions.push(Prisma.sql`f."area_size" >= ${filters.area_min}`);
  }
  if (filters.area_max !== null) {
    conditions.push(Prisma.sql`f."area_size" <= ${filters.area_max}`);
  }
  if (filters.bedrooms !== null) {
    conditions.push(Prisma.sql`f."bedrooms" >= ${filters.bedrooms}`);
  }
  if (filters.bathrooms !== null) {
    conditions.push(Prisma.sql`f."bathrooms" >= ${filters.bathrooms}`);
  }

  for (const amenity of filters.amenities) {
    // Tên cột lấy từ whitelist nên an toàn; vẫn dùng Prisma.raw cho rõ ràng.
    const column = Prisma.raw(`f."${amenity}"`);
    conditions.push(Prisma.sql`${column} IS TRUE`);
  }

  if (filters.post_type !== null) {
    conditions.push(Prisma.sql`p."post_type" = ${filters.post_type}`);
  }

  // Tin đăng không có cột giới tính -> phải đọc câu chữ. Khi người dùng yêu cầu
  // "phòng cho nam", loại các tin ghi rõ chỉ dành cho nữ (và ngược lại).
  // immutable_unaccent + lower để bắt được cả tin viết không dấu.
  if (filters.gender !== null) {
    const opposite =
      filters.gender === 'male' ? FEMALE_ONLY_PATTERNS : MALE_ONLY_PATTERNS;
    const haystack = Prisma.sql`lower(immutable_unaccent(p."title" || ' ' || COALESCE(p."content", '')))`;
    const hits = opposite.map((phrase) => Prisma.sql`strpos(${haystack}, ${phrase}) > 0`);
    conditions.push(Prisma.sql`NOT (${Prisma.join(hits, ' OR ')})`);
  }

  if (wardIds && wardIds.length > 0) {
    conditions.push(Prisma.sql`w."ward_id" IN (${Prisma.join(wardIds)})`);
  }

  if (geo && geo.soft !== true) {
    const latSpan = geo.radiusKm / 111.0;
    const lngSpan = geo.radiusKm / (111.0 * Math.cos((geo.lat * Math.PI) / 180));
    const minLat = geo.lat - latSpan;
    const maxLat = geo.lat + latSpan;
    const minLng = geo.lng - lngSpan;
    const maxLng = geo.lng + lngSpan;

    // Hộp bao giúp dùng được index (lat, lng); haversine mới là điều kiện thật.
    conditions.push(Prisma.sql`
      ad."lat"::float8 BETWEEN ${minLat} AND ${maxLat}
      AND ad."lng"::float8 BETWEEN ${minLng} AND ${maxLng}
    `);
    conditions.push(Prisma.sql`${haversineSql(geo)} <= ${geo.radiusKm}`);
  }

  if (conditions.length === 0) return Prisma.empty;

  return Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
};

// ─────────────────────────────────────────────────────────────────────────────
// QUERY
// ─────────────────────────────────────────────────────────────────────────────

interface QueryOptions {
  filters: SearchFilters;
  wardIds: number[] | null;
  geo: GeoFilter | null;
  vectorLiteral: string | null;
  lexicalQuery: string;
  wardHintId: number | null;
  distanceWeight: number;
  limit: number;
  offset: number;
}

const runQuery = async (opts: QueryOptions): Promise<RawRow[]> => {
  const query = normalizeText(opts.lexicalQuery);
  const capacity = /\b(?:cho|toi da|o duoc)\s+(\d{1,2})\s*(?:nguoi|ban)\b/.exec(query)?.[1]
    ?? /\bo ghep\s+(\d{1,2})\s*(?:nguoi|ban)\b/.exec(query)?.[1];
  const description = Prisma.sql`lower(immutable_unaccent(p."title" || ' ' || COALESCE(p."content", '')))`;
  const evidence = [
    [/\bchung cu mini\b/, 'chung cu mini'],
    [/\b(yen tinh|khong on ao)\b/, '(yen tinh|khong on ao|it tieng on)'],
    [/\b(phu hop|cho|danh cho) sinh vien\b/, '(phu hop|cho|danh cho|uu tien) sinh vien'],
  ] as const;
  const preferences = evidence.filter(([pattern]) => pattern.test(query))
    .map(([, pattern]) => Prisma.sql`CASE WHEN ${description} ~ ${pattern} THEN 1 ELSE 0 END`);
  const descriptionScore = preferences.length
    ? Prisma.sql`(${Prisma.join(preferences, ' + ')}) * 0.2`
    : Prisma.sql`0::float8`;
  // Chỉ xác nhận sức chứa khi tin đăng nêu rõ số người.
  const capacityMatch = capacity
    ? Prisma.sql`${description} ~ ${`(?:^|[^a-z0-9])(?:cho |toi da |o duoc |suc chua |o ghep )${capacity} *(?:nguoi|ban)(?:$|[^a-z0-9])`}`
    : Prisma.sql`TRUE`;
  const where = buildWhere(opts.filters, opts.wardIds, opts.geo, capacityMatch);
  const kmExpr = opts.geo ? haversineSql(opts.geo) : Prisma.sql`NULL::float8`;

  const cand = Prisma.sql`
    WITH cand AS MATERIALIZED (
      SELECT
        p."post_id"                                AS post_id,
        p."title"                                  AS title,
        ${descriptionScore}                         AS description_score,
        COALESCE(r."discount_price", r."original_price")::float8 AS price,
        w."ward_name"                              AS ward_name,
        w."ward_id"                                AS ward_id,
        ad."detail"                                AS address_detail,
        f."area_size"::float8                      AS area_size,
        f."bedrooms"                               AS bedrooms,
        f."bathrooms"                              AS bathrooms,
        p."has_ai_images"                          AS has_ai_images,
        ad."geo_source"                            AS geo_source,
        ${kmExpr}                                  AS km
      FROM "Posts" p
      JOIN "Rooms" r            ON r."room_id" = p."room_id"
      JOIN "Addresses" ad       ON ad."address_id" = r."address_id"
      JOIN "Wards" w            ON w."ward_id" = ad."ward_id"
      LEFT JOIN "RoomFeatures" f ON f."room_id" = r."room_id"
      ${where}
    )
  `;

  const thumbJoin = (alias: string) => Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT m."file_url" AS file_url
      FROM "Media" m
      WHERE m."post_id" = ${Prisma.raw(`${alias}."post_id"`)} AND m."file_type" = 'image'
      ORDER BY m."media_id" ASC
      LIMIT 1
    ) thumb ON TRUE
  `;

  const boostExpr =
    opts.wardHintId !== null
      ? Prisma.sql`CASE WHEN s."ward_id" = ${opts.wardHintId} THEN ${WARD_BOOST}::float8 ELSE 0 END`
      : Prisma.sql`0::float8`;

  // Thang chuẩn hoá khoảng cách. Khi đã "thả" bán kính (soft) vẫn giữ thang
  // tối thiểu 5 km để tin gần vẫn được ưu tiên.
  const geoScale = opts.geo
    ? opts.geo.soft === true
      ? Math.max(opts.geo.radiusKm, 5)
      : opts.geo.radiusKm
    : 0;

  if (opts.vectorLiteral) {
    const vec = Prisma.raw(`'${opts.vectorLiteral}'::vector`);

    const scoreExpr = Prisma.sql`
      (1 - ${opts.distanceWeight}) * COALESCE(1 - s."distance", 0)
      + ${opts.distanceWeight} * GREATEST(0, 1 - s."km" / ${geoScale})
      + ${boostExpr} + s."description_score"
    `;

    // Đã "thả" bán kính -> người dùng muốn thấy tin GẦN NHẤT trước;
    // còn trong bán kính -> cân bằng ngữ nghĩa và khoảng cách.
    const orderBy = opts.geo
      ? opts.geo.soft === true
        ? Prisma.sql`ORDER BY s."km" ASC, ${scoreExpr} DESC, s."post_id" DESC`
        : Prisma.sql`ORDER BY ${scoreExpr} DESC, s."km" ASC, s."post_id" DESC`
      : Prisma.sql`
          ORDER BY (COALESCE(s."distance", 1.0) - ${boostExpr} - s."description_score") ASC, s."post_id" DESC
        `;

    return prisma.$queryRaw<RawRow[]>`
      ${cand}
      SELECT
        s."post_id"       AS post_id,
        s."title"         AS title,
        s."price"         AS price,
        s."ward_name"     AS ward_name,
        s."address_detail" AS address_detail,
        s."area_size"     AS area_size,
        s."bedrooms"      AS bedrooms,
        s."bathrooms"     AS bathrooms,
        s."has_ai_images" AS has_ai_images,
        s."geo_source"    AS geo_source,
        s."km"            AS km,
        s."distance"      AS distance,
        NULL::float8      AS lexical_score,
        thumb."file_url"  AS thumbnail
      FROM (
        SELECT
          c.*,
          (e."embedding" <=> ${vec}) AS distance
        FROM cand c
        LEFT JOIN "PostEmbeddings" e ON e."post_id" = c."post_id"
      ) s
      ${thumbJoin('s')}
      ${orderBy}
      LIMIT ${opts.limit} OFFSET ${opts.offset}
    `;
  }

  // Fallback lexical: xếp hạng bằng trigram similarity trên title+content
  const lexicalScoreExpr = Prisma.sql`
    (1 - ${opts.distanceWeight}) * COALESCE(s."lexical_score", 0)
    + ${opts.distanceWeight} * GREATEST(0, 1 - s."km" / ${geoScale})
    + ${boostExpr} + s."description_score"
  `;

  const orderBy = opts.geo
    ? opts.geo.soft === true
      ? Prisma.sql`ORDER BY s."km" ASC, ${lexicalScoreExpr} DESC, s."post_id" DESC`
      : Prisma.sql`ORDER BY ${lexicalScoreExpr} DESC, s."km" ASC, s."post_id" DESC`
    : Prisma.sql`ORDER BY (s."lexical_score" + s."description_score") DESC, s."post_id" DESC`;

  return prisma.$queryRaw<RawRow[]>`
    ${cand}
    SELECT
      s."post_id"       AS post_id,
      s."title"         AS title,
      s."price"         AS price,
      s."ward_name"     AS ward_name,
      s."address_detail" AS address_detail,
      s."area_size"     AS area_size,
      s."bedrooms"      AS bedrooms,
      s."bathrooms"     AS bathrooms,
      s."has_ai_images" AS has_ai_images,
      s."geo_source"    AS geo_source,
      s."km"            AS km,
      NULL::float8      AS distance,
      s."lexical_score" AS lexical_score,
      thumb."file_url"  AS thumbnail
    FROM (
      SELECT
        c.*,
        similarity(
          immutable_unaccent(lower(coalesce(p."title", '') || ' ' || coalesce(p."content", ''))),
          immutable_unaccent(lower(${opts.lexicalQuery}))
        )::float8 AS lexical_score
      FROM cand c
      JOIN "Posts" p ON p."post_id" = c."post_id"
    ) s
    ${thumbJoin('s')}
    ${orderBy}
    LIMIT ${opts.limit} OFFSET ${opts.offset}
  `;
};

const toHit = (row: RawRow): SearchHit => {
  const distance = toNumber(row.distance);
  const km = toNumber(row.km);
  const roundedKm = km === null ? null : Math.round(km * 100) / 100;
  const geoSource = toGeoSource(row.geo_source);
  const distanceText = formatDistance(roundedKm);

  return {
    post_id: row.post_id,
    title: row.title,
    price: toNumber(row.price),
    ward_name: row.ward_name,
    address_detail: row.address_detail,
    area_size: toNumber(row.area_size),
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    has_ai_images: row.has_ai_images,
    thumbnail: row.thumbnail,
    similarity: distance === null ? null : Math.round((1 - distance) * 10000) / 10000,
    lexical_score:
      row.lexical_score === null
        ? null
        : Math.round((toNumber(row.lexical_score) ?? 0) * 10000) / 10000,
    distance_km: roundedKm,
    distance_text: distanceText,
    // Tâm phường có sai số 0,5–1 km -> UI nên nói "khoảng"
    distance_display:
      distanceText === null
        ? null
        : geoSource === 'ward_centroid'
          ? `khoảng ${distanceText}`
          : distanceText,
    geo_source: geoSource,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// NỚI LỎNG
// ─────────────────────────────────────────────────────────────────────────────

/** Bộ lọc tại một mức nới lỏng. */
interface AttemptFilters {
  filters: SearchFilters;
  wardIds: number[] | null;
  geo: GeoFilter | null;
  relaxed: RelaxationInfo[];
}

/**
 * Thứ tự nới lỏng (theo thiết kế):
 *   giá ×1.15 -> giá ×1.30 -> bán kính ×1.5 (tối đa 10 km) -> bỏ tiện ích -> bỏ vị trí
 */
const buildAttempts = (
  filters: SearchFilters,
  wardIds: number[] | null,
  geo: GeoFilter | null,
): AttemptFilters[] => {
  const attempts: AttemptFilters[] = [{ filters, wardIds, geo, relaxed: [] }];
  let current = attempts[0] as AttemptFilters;

  const push = (next: AttemptFilters) => {
    attempts.push(next);
    current = next;
  };

  // 1) Nới giá
  if (filters.price_max !== null && (filters.price_min === null || filters.price_min < filters.price_max)) {
    for (const factor of RELAX_PRICE_STEPS) {
      const newMax = Math.round(filters.price_max * factor);
      push({
        filters: { ...current.filters, price_max: newMax },
        wardIds,
        geo,
        relaxed: [
          ...current.relaxed,
          { field: 'price_max', from: String(filters.price_max), to: String(newMax) },
        ],
      });
    }
  }

  // 2) Nới bán kính ×1.5 (tối đa 10 km)
  if (geo) {
    const newRadius = relaxRadiusKm(geo.radiusKm);
    if (newRadius > geo.radiusKm) {
      push({
        filters: current.filters,
        wardIds,
        geo: { ...geo, radiusKm: newRadius },
        relaxed: [
          ...current.relaxed,
          { field: 'radius_km', from: String(geo.radiusKm), to: String(newRadius) },
        ],
      });
    }
  }

  // 3) Bỏ tiện ích
  if (filters.amenities.length > 0) {
    push({
      filters: { ...current.filters, amenities: [] },
      wardIds,
      geo: current.geo,
      relaxed: [
        ...current.relaxed,
        { field: 'amenities', from: filters.amenities.join(','), to: '' },
      ],
    });
  }

  // 4) Bỏ lọc giới tính (sau tiện ích, trước khi bỏ khu vực)
  if (current.filters.gender !== null) {
    push({
      filters: { ...current.filters, gender: null },
      wardIds: current.wardIds,
      geo: current.geo,
      relaxed: [
        ...current.relaxed,
        {
          field: 'gender',
          from: current.filters.gender === 'male' ? 'nam' : 'nữ',
          to: '',
        },
      ],
    });
  }

  // 5) Bỏ lọc phường (chỉ có khi tìm theo phường)
  if (wardIds && wardIds.length > 0) {
    push({
      filters: current.filters,
      wardIds: null,
      geo: current.geo,
      relaxed: [...current.relaxed, { field: 'ward_id', from: wardIds.join(','), to: '' }],
    });
  }

  // 6) Bỏ lọc bán kính — bước cuối cùng.
  //    Vẫn giữ tâm để tính distance_km (soft) cho UI hiển thị "cách X km".
  if (current.geo && current.geo.soft !== true) {
    push({
      filters: current.filters,
      wardIds: current.wardIds,
      geo: { ...current.geo, soft: true },
      relaxed: [
        ...current.relaxed,
        { field: 'radius_km', from: String(current.geo.radiusKm), to: 'không giới hạn' },
      ],
    });
  }

  return attempts;
};

export interface HybridSearchParams {
  /** Bộ lọc đã resolve (ward_ids là lọc cứng). */
  filters: ResolvedFilters;
  /** Câu gốc người dùng nhập (dùng cho lexical fallback). */
  originalQuery: string;
  /** Phường gợi ý từ địa danh — chỉ dùng để boost, không lọc. */
  wardHintId: number | null;
  /** Tâm + bán kính đã resolve từ bảng tra. Null = tìm theo phường/không vị trí. */
  geo: GeoFilter | null;
  /** Trọng số cho điểm khoảng cách (0..1). Còn lại dành cho điểm ngữ nghĩa. */
  distanceWeight: number;
  limit: number;
  /** Bỏ qua N kết quả đầu (phân trang). Khi > 0 sẽ KHÔNG nới lỏng bộ lọc. */
  offset: number;
}

export interface HybridSearchResult {
  hits: SearchHit[];
  vectorUsed: boolean;
  embeddingMs: number | null;
  dbMs: number;
  relaxed: RelaxationInfo[];
  warnings: string[];
}

const describeRelaxation = (info: RelaxationInfo): string => {
  switch (info.field) {
    case 'price_max':
      return `giá lên ${(Number(info.to) / 1_000_000).toFixed(1)} triệu`;
    case 'amenities':
      return 'bỏ lọc tiện ích';
    case 'gender':
      return 'bỏ lọc giới tính';
    case 'ward_id':
      return 'bỏ lọc khu vực';
    case 'radius_km':
      return info.to === 'không giới hạn'
        ? 'bỏ giới hạn bán kính'
        : `bán kính lên ${info.to.replace('.', ',')} km`;
    default:
      return info.field;
  }
};

export const hybridSearch = async (params: HybridSearchParams): Promise<HybridSearchResult> => {
  const warnings: string[] = [];

  // 1) Vector cho câu hỏi ngữ nghĩa
  const semanticText = params.filters.semantic_query ?? params.originalQuery;
  const embedStarted = Date.now();
  const queryVector = await embedQuery(semanticText);
  const embeddingMs = queryVector ? Date.now() - embedStarted : null;

  if (!queryVector) {
    warnings.push(
      'Embedding service không phản hồi — đang xếp hạng bằng trigram (kém chính xác hơn). ' +
        'Chạy: python tools/embedding_service.py',
    );
  }

  const vectorLiteral = queryVector ? toVectorLiteral(queryVector.vector) : null;

  // Trang 2 trở đi KHÔNG được nới lỏng: nếu trang vượt quá số kết quả thì trả
  // rỗng, chứ không tự đổi bộ lọc (sẽ trả trùng/khác trang 1).
  const allAttempts = buildAttempts(params.filters, params.filters.ward_ids, params.geo);
  const attempts =
    params.offset > 0 ? [allAttempts[0] as AttemptFilters] : allAttempts;

  const dbStarted = Date.now();
  let used = attempts[0] as AttemptFilters;
  let rows: RawRow[] = [];

  for (const attempt of attempts) {
    rows = await runQuery({
      filters: attempt.filters,
      wardIds: attempt.wardIds,
      geo: attempt.geo,
      vectorLiteral,
      lexicalQuery: params.originalQuery,
      wardHintId: params.wardHintId,
      distanceWeight: params.distanceWeight,
      limit: params.limit,
      offset: params.offset,
    });

    used = attempt;
    if (rows.length > 0) break;
  }

  const dbMs = Date.now() - dbStarted;

  // Chốt an toàn: không bao giờ trả tin ngoài bán kính (sai số dấu phẩy động).
  // Bỏ qua khi đã nới bỏ giới hạn bán kính (soft).
  if (used.geo && used.geo.soft !== true) {
    const radius = used.geo.radiusKm;
    rows = rows.filter((row) => {
      const km = toNumber(row.km);
      return km === null || km <= radius + 1e-9;
    });
  }

  if (rows.length > 0 && used.relaxed.length > 0) {
    const parts = used.relaxed.map(describeRelaxation);
    warnings.push(`Không có kết quả đúng yêu cầu — đã nới: ${parts.join(', ')}.`);
  }

  return {
    hits: rows.map(toHit),
    vectorUsed: vectorLiteral !== null,
    embeddingMs,
    dbMs,
    relaxed: used.relaxed,
    warnings,
  };
};

export const __searchPrisma = prisma;
