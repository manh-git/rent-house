/**
 * TÌM BẠN Ở GHÉP: lọc CỨNG bằng SQL + xếp hạng bằng vector.
 *
 * Luồng (giống `search/hybrid-search.service.ts` bên phòng trọ):
 *   1. Nhận bộ lọc đã trích xuất (giới tính, ngân sách, tuổi, khu vực).
 *   2. Lấy vector câu hỏi từ embedding service (prefix "query").
 *   3. SQL: WHERE <lọc cứng> ORDER BY embedding <=> query_vector LIMIT n.
 *   4. Rỗng → nới lỏng dần (ngân sách +15%/+30%, nới tuổi ±5, bỏ khu vực).
 *   5. Không có vector → xếp hạng lexical bằng trigram (không chết).
 *
 * Lưu ý nghiệp vụ:
 *   - Chỉ lấy hồ sơ đang hoạt động (`is_active`).
 *   - Không trả về hồ sơ của chính người đang tìm (`exclude_user_id`).
 *   - Hồ sơ KHÔNG ghi giới tính sẽ bị loại khi có lọc giới tính (tránh gợi ý sai).
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { embedQuery, toVectorLiteral } from '../search/embedding.client.js';
import type {
  MatchMeta,
  ExtractionResult,
  RelaxationInfo,
  ResolvedRoommateFilters,
  RoommateFilters,
  RoommateHit,
} from './types.js';

const prisma = new PrismaClient();

const RELAX_STEPS = [1.15, 1.3];
const AGE_WIDEN = 5;
const STUDENT_OCCUPATION = '\\m(sinh[[:space:]]+vien|hoc[[:space:]]+sinh)\\M';
const WORKER_OCCUPATION = '\\m(di lam|lam viec|nhan vien|chuyen vien|cong nhan|ky su|ke toan|lap trinh vien|quan ly|truong nhom|giao vien|giang vien|y ta|dieu duong|bac si|luat su|tai xe|ban hang|kinh doanh|freelancer|designer|thiet ke|lam tu do|tho)\\M';
const NON_WORKING_OCCUPATION = '\\m(thuc tap sinh|that nghiep|chua di lam|khong di lam|dang tim viec|nghi huu)\\M';

interface RawRow {
  request_id: number;
  sender_id: number;
  full_name: string | null;
  avatar_url: string | null;
  title: string;
  gender: string | null;
  preferred_gender: string | null;
  age: number | null;
  min_age: number | null;
  max_age: number | null;
  occupation: string | null;
  budget: number | string | null;
  habits: string | null;
  ward_id: number | null;
  ward_name: string | null;
  move_in_date: Date | null;
  created_at: Date;
  distance: number | null;
  lexical_score: number | null;
}

const toNumber = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

interface Attempt {
  filters: RoommateFilters;
  wardIds: number[] | null;
  relaxed: RelaxationInfo[];
}

/** Sinh các mức nới lỏng khi không có kết quả. */
const buildAttempts = (
  filters: RoommateFilters,
  wardIds: number[] | null,
  keepLocation: boolean,
): Attempt[] => {
  const attempts: Attempt[] = [{ filters, wardIds, relaxed: [] }];

  // Nới ngân sách
  for (const factor of RELAX_STEPS) {
    if (filters.budget_max === null) break;
    const newMax = Math.round(filters.budget_max * factor);
    attempts.push({
      filters: { ...filters, budget_max: newMax },
      wardIds,
      relaxed: [{ field: 'budget_max', from: String(filters.budget_max), to: String(newMax) }],
    });
  }

  const widestBudget =
    filters.budget_max === null
      ? null
      : Math.round(filters.budget_max * (RELAX_STEPS[RELAX_STEPS.length - 1] ?? 1));

  // Nới tuổi ±5
  if (filters.age_min !== null || filters.age_max !== null) {
    attempts.push({
      filters: {
        ...filters,
        budget_max: widestBudget,
        age_min: filters.age_min !== null ? Math.max(16, filters.age_min - AGE_WIDEN) : null,
        age_max: filters.age_max !== null ? Math.min(80, filters.age_max + AGE_WIDEN) : null,
      },
      wardIds,
      relaxed: [
        ...(widestBudget !== filters.budget_max
          ? [{ field: 'budget_max' as const, from: String(filters.budget_max), to: String(widestBudget) }]
          : []),
        {
          field: 'age',
          from: `${filters.age_min ?? '?'}..${filters.age_max ?? '?'}`,
          to: `${filters.age_min !== null ? filters.age_min - AGE_WIDEN : '?'}..${
            filters.age_max !== null ? filters.age_max + AGE_WIDEN : '?'
          }`,
        },
      ],
    });
  }

  // Bỏ lọc khu vực
  if (!keepLocation && wardIds && wardIds.length > 0) {
    attempts.push({
      filters: {
        ...filters,
        budget_max: widestBudget,
        age_min: filters.age_min !== null ? Math.max(16, filters.age_min - AGE_WIDEN) : null,
        age_max: filters.age_max !== null ? Math.min(80, filters.age_max + AGE_WIDEN) : null,
      },
      wardIds: null,
      relaxed: [
        ...(widestBudget !== filters.budget_max
          ? [{ field: 'budget_max' as const, from: String(filters.budget_max), to: String(widestBudget) }]
          : []),
        ...(filters.age_min !== null || filters.age_max !== null
          ? [
              {
                field: 'age' as const,
                from: `${filters.age_min ?? '?'}..${filters.age_max ?? '?'}`,
                to: 'nới ±5',
              },
            ]
          : []),
        { field: 'ward_id', from: wardIds.join(','), to: '' },
      ],
    });
  }

  return attempts;
};

const buildWhere = (
  filters: RoommateFilters,
  wardIds: number[] | null,
  excludeUserId: number | null,
): Prisma.Sql => {
  const conditions: Prisma.Sql[] = [Prisma.sql`r."is_active" IS TRUE`];

  if (excludeUserId !== null) {
    conditions.push(Prisma.sql`r."sender_id" <> ${excludeUserId}`);
  }

  // Giới tính của người đăng hồ sơ
  if (filters.gender !== null) {
    conditions.push(Prisma.sql`r."gender" = ${filters.gender}`);
  }

  // Hồ sơ phải chấp nhận giới tính người đang tìm ("any" = không yêu cầu)
  if (filters.accepts_gender !== null) {
    conditions.push(
      Prisma.sql`(r."preferred_gender" IS NULL OR r."preferred_gender" IN ('any', ${filters.accepts_gender}))`,
    );
  }

  if (filters.budget_max !== null) {
    conditions.push(Prisma.sql`r."budget" <= ${filters.budget_max}`);
  }
  if (filters.budget_min !== null) {
    conditions.push(filters.budget_min_exclusive
      ? Prisma.sql`r."budget" > ${filters.budget_min}`
      : Prisma.sql`r."budget" >= ${filters.budget_min}`);
  }

  if (filters.age_min !== null) {
    conditions.push(Prisma.sql`r."age" >= ${filters.age_min}`);
  }
  if (filters.age_max !== null) {
    conditions.push(Prisma.sql`r."age" <= ${filters.age_max}`);
  }

  if (wardIds && wardIds.length > 0) {
    conditions.push(Prisma.sql`r."ward_id" IN (${Prisma.join(wardIds)})`);
  }

  return Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
};

interface QueryOptions {
  filters: RoommateFilters;
  wardIds: number[] | null;
  excludeUserId: number | null;
  vectorLiteral: string | null;
  lexicalQuery: string;
  wardHintId: number | null;
  limit: number;
  studentOnly?: boolean;
  workerOnly?: boolean;
  universityAliases?: string[];
}

const SELECT_COLUMNS = Prisma.sql`
  r."request_id"        AS request_id,
  r."sender_id"         AS sender_id,
  u."full_name"         AS full_name,
  u."avatar_url"        AS avatar_url,
  r."title"             AS title,
  r."gender"            AS gender,
  r."preferred_gender"  AS preferred_gender,
  r."age"               AS age,
  r."min_age"           AS min_age,
  r."max_age"           AS max_age,
  r."occupation"        AS occupation,
  r."budget"::float8    AS budget,
  r."habits"            AS habits,
  r."ward_id"           AS ward_id,
  w."ward_name"         AS ward_name,
  r."move_in_date"      AS move_in_date,
  r."created_at"        AS created_at
`;

const JOINS = Prisma.sql`
  FROM "RoommateRequests" r
  JOIN "Users" u ON u."user_id" = r."sender_id"
  LEFT JOIN "Wards" w ON w."ward_id" = r."ward_id"
`;

const runQuery = async (opts: QueryOptions): Promise<RawRow[]> => {
  const where = buildWhere(opts.filters, opts.wardIds, opts.excludeUserId);
  const occupation = Prisma.sql`immutable_unaccent(lower(coalesce(r."occupation", '')))`;
  const studentFilter = opts.studentOnly
    ? Prisma.sql`AND ${occupation} ~ ${'\\msinh[[:space:]]+vien\\M'}`
    : Prisma.empty;
  const workerFilter = opts.workerOnly
    ? Prisma.sql`AND ${occupation} ~ ${WORKER_OCCUPATION}
        AND ${occupation} !~ ${STUDENT_OCCUPATION}
        AND ${occupation} !~ ${NON_WORKING_OCCUPATION}`
    : Prisma.empty;
  const schoolFilter = opts.universityAliases?.length
    ? Prisma.sql`AND (${Prisma.join(opts.universityAliases.map((alias) =>
        Prisma.sql`${occupation} ~ ${`\\m${alias}\\M`}`), ' OR ')})`
    : Prisma.empty;

  if (opts.vectorLiteral) {
    const vec = Prisma.raw(`'${opts.vectorLiteral}'::vector`);
    // Cộng thêm điểm cho hồ sơ đúng khu vực gợi ý (soft boost, không lọc cứng)
    const boost =
      opts.wardHintId !== null
        ? Prisma.sql`CASE WHEN r."ward_id" = ${opts.wardHintId} THEN 0.05::float8 ELSE 0 END`
        : Prisma.sql`0::float8`;

    return prisma.$queryRaw<RawRow[]>`
      SELECT
        ${SELECT_COLUMNS},
        (e."embedding" <=> ${vec})   AS distance,
        NULL::float8                 AS lexical_score
      ${JOINS}
      LEFT JOIN "RoommateEmbeddings" e ON e."request_id" = r."request_id"
      ${where}
      ${studentFilter}
      ${workerFilter}
      ${schoolFilter}
      ORDER BY (COALESCE(e."embedding" <=> ${vec}, 1.0) - ${boost}) ASC,
               r."created_at" DESC
      LIMIT ${opts.limit}
    `;
  }

  // Fallback lexical: trigram trên tiêu đề + thói quen + nghề nghiệp
  return prisma.$queryRaw<RawRow[]>`
    SELECT
      ${SELECT_COLUMNS},
      NULL::float8 AS distance,
      similarity(
        immutable_unaccent(lower(
          coalesce(r."title", '') || ' ' ||
          coalesce(r."habits", '') || ' ' ||
          coalesce(r."occupation", '')
        )),
        immutable_unaccent(lower(${opts.lexicalQuery}))
      )::float8 AS lexical_score
    ${JOINS}
    ${where}
    ${studentFilter}
    ${workerFilter}
    ${schoolFilter}
    ORDER BY lexical_score DESC, r."created_at" DESC
    LIMIT ${opts.limit}
  `;
};

const toHit = (row: RawRow): RoommateHit => ({
  request_id: row.request_id,
  sender_id: row.sender_id,
  full_name: row.full_name,
  avatar_url: row.avatar_url,
  title: row.title,
  gender: row.gender,
  preferred_gender: row.preferred_gender,
  age: row.age,
  min_age: row.min_age,
  max_age: row.max_age,
  occupation: row.occupation,
  budget: toNumber(row.budget),
  habits: row.habits,
  ward_id: row.ward_id,
  ward_name: row.ward_name,
  move_in_date: row.move_in_date ? row.move_in_date.toISOString() : null,
  created_at: row.created_at.toISOString(),
  similarity: row.distance === null ? null : Math.max(0, 1 - Number(row.distance)),
  lexical_score: row.lexical_score === null ? null : Number(row.lexical_score),
});

export interface MatchOptions {
  filters: RoommateFilters;
  keepLocation?: boolean;
  studentOnly?: boolean;
  workerOnly?: boolean;
  university?: ExtractionResult['university'];
  wardIds: number[] | null;
  /** ID người đang tìm — dùng để loại hồ sơ của chính họ. */
  excludeUserId: number | null;
  wardHintId?: number | null;
  limit?: number;
}

export interface MatchResult {
  hits: RoommateHit[];
  meta: MatchMeta;
}

/** Chạy matching: lọc cứng + xếp hạng vector, tự nới lỏng khi rỗng. */
export const matchRoommates = async (opts: MatchOptions): Promise<MatchResult> => {
  const started = Date.now();
  const limit = Math.min(Math.max(1, opts.limit ?? 10), 50);
  const warnings: string[] = [];
  if (opts.wardIds?.length === 0) {
    return {
      hits: [],
      meta: {
        total: 0, vector_used: false, embedding_ms: null, db_ms: 0,
        took_ms: Date.now() - started, relaxed: [], warnings,
      },
    };
  }

  // 1) Vector câu hỏi
  const embedStarted = Date.now();
  const queryText = opts.filters.semantic_query?.trim() ?? '';
  const queryVector = queryText.length > 0 ? await embedQuery(queryText) : null;
  const embeddingMs = queryVector ? Date.now() - embedStarted : null;

  if (queryText.length > 0 && !queryVector) {
    warnings.push(
      'Embedding service không phản hồi — đang xếp hạng bằng trigram (kém chính xác hơn). ' +
        'Chạy: python tools/embedding_service.py',
    );
  }

  const vectorLiteral = queryVector ? toVectorLiteral(queryVector.vector) : null;

  // 2) Thử lần lượt các mức lọc
  const dbStarted = Date.now();
  const attempts = opts.university
    ? [
        { filters: opts.filters, wardIds: opts.wardIds, relaxed: [], universityAliases: opts.university.aliases, schoolFallback: false },
        ...(opts.university.nearbyWardIds.length > 0 ? [
          { filters: opts.filters, wardIds: opts.university.nearbyWardIds, relaxed: [], universityAliases: undefined, schoolFallback: true },
        ] : []),
      ]
    : buildAttempts(opts.filters, opts.wardIds, opts.keepLocation ?? false).map((attempt) => ({
        ...attempt, universityAliases: undefined, schoolFallback: false,
      }));
  let rows: RawRow[] = [];
  let relaxed: RelaxationInfo[] = [];
  let schoolFallback = false;

  for (const attempt of attempts) {
    rows = await runQuery({
      filters: attempt.filters,
      wardIds: attempt.wardIds,
      excludeUserId: opts.excludeUserId,
      vectorLiteral,
      lexicalQuery: queryText,
      wardHintId: opts.wardHintId ?? null,
      limit,
      studentOnly: opts.studentOnly,
      workerOnly: opts.workerOnly,
      universityAliases: attempt.universityAliases,
    });
    if (rows.length > 0) {
      relaxed = attempt.relaxed;
      schoolFallback = attempt.schoolFallback;
      break;
    }
  }

  const dbMs = Date.now() - dbStarted;

  if (relaxed.length > 0) {
    warnings.push(
      'Không có hồ sơ khớp hoàn toàn — đã nới lỏng: ' +
        relaxed.map((r) => `${r.field} (${r.from} → ${r.to || 'bỏ'})`).join(', '),
    );
  }

  return {
    hits: rows.map(toHit),
    meta: {
      total: rows.length,
      school_fallback: schoolFallback,
      vector_used: vectorLiteral !== null,
      embedding_ms: embeddingMs,
      db_ms: dbMs,
      took_ms: Date.now() - started,
      relaxed,
      warnings,
    },
  };
};

/**
 * Tìm hồ sơ TƯƠNG TỰ một hồ sơ đã có (dùng vector đã lưu, không cần embedding câu hỏi).
 * Hữu ích cho màn hình "Xem hồ sơ" → "Người tương tự".
 */
export const findSimilarRoommates = async (
  requestId: number,
  limit = 10,
): Promise<RoommateHit[]> => {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    WITH target AS (
      SELECT e."embedding" AS embedding
      FROM "RoommateEmbeddings" e
      WHERE e."request_id" = ${requestId} AND e."embedding" IS NOT NULL
    )
    SELECT
      ${SELECT_COLUMNS},
      (e."embedding" <=> (SELECT embedding FROM target)) AS distance,
      NULL::float8 AS lexical_score
    ${JOINS}
    JOIN "RoommateEmbeddings" e ON e."request_id" = r."request_id"
    WHERE r."is_active" IS TRUE
      AND r."request_id" <> ${requestId}
      AND (SELECT embedding FROM target) IS NOT NULL
    ORDER BY (e."embedding" <=> (SELECT embedding FROM target)) ASC
    LIMIT ${Math.min(Math.max(1, limit), 50)}
  `);

  return rows.map(toHit);
};

/** Chuyển bộ lọc đã resolve (có ward_id) sang dạng dùng cho matchRoommates. */
export const toMatchFilters = (
  resolved: ResolvedRoommateFilters,
): { filters: RoommateFilters; wardIds: number[] | null } => {
  const { ward_id: _wardId, ward_ids: wardIds, ...filters } = resolved;
  return { filters, wardIds };
};
