/**
 * Sinh & lưu embedding cho HỒ SƠ TÌM BẠN Ở GHÉP.
 *
 * Cùng triết lý với `search/post-embedding.service.ts`:
 *   - Văn bản hồ sơ được ghép từ các trường có cấu trúc + mô tả tự do.
 *   - Tiền tố E5 `passage: ` (do embedding service thêm), hash trên chuỗi đã prefix.
 *   - Tự động chạy khi tạo/sửa hồ sơ; cron chạy bù khi service tắt.
 *   - Không bao giờ ném lỗi ra luồng đăng tin: service tắt => cron nhặt lại sau.
 */
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { embedTexts, toVectorLiteral } from '../search/embedding.client.js';

const prisma = new PrismaClient();

export const ROOMMATE_EMBEDDING_MODEL = 'intfloat/multilingual-e5-small';

/** Khớp `PASSAGE_PREFIX` của pipeline Python — hash tính trên chuỗi đã có tiền tố. */
const PASSAGE_PREFIX = 'passage: ';

const readConfig = () => ({
  autoIndex: (process.env.EMBEDDING_AUTO_INDEX ?? 'true').toLowerCase() !== 'false',
  indexTimeoutMs: Number(process.env.EMBEDDING_INDEX_TIMEOUT_MS ?? 15000),
});

// ---------------------------------------------------------------------------
// Dựng văn bản hồ sơ
// ---------------------------------------------------------------------------

interface ProfileSource {
  title: string;
  gender: string | null;
  preferred_gender: string | null;
  age: number | null;
  min_age: number | null;
  max_age: number | null;
  budget: Prisma.Decimal | null;
  occupation: string | null;
  habits: string | null;
  move_in_date: Date | null;
  ward_name: string | null;
  district_name: string | null;
  room:
    | {
        original_price: Prisma.Decimal | null;
        discount_price: Prisma.Decimal | null;
        area_size: Prisma.Decimal | null;
        ward_name: string | null;
      }
    | null;
}

const GENDER_VI: Record<string, string> = {
  male: 'Nam',
  female: 'Nữ',
  other: 'Khác',
  any: 'Không yêu cầu',
};

const fmtNum = (n: number): string =>
  Number.isInteger(n) ? String(n) : String(Number(n.toFixed(1)));

const fmtDate = (d: Date): string =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

/**
 * Ghép hồ sơ thành văn bản giàu ngữ nghĩa để nhúng.
 * Thứ tự: tiêu đề → bản thân → ngân sách → khu vực → mong muốn → thói quen.
 */
export const buildRoommateProfileText = (p: ProfileSource): string => {
  const parts: string[] = [];

  if (p.title.trim()) parts.push(p.title.trim());
  parts.push('Hồ sơ tìm bạn ở ghép.');

  // Bản thân
  const self: string[] = [];
  if (p.gender) self.push(GENDER_VI[p.gender] ?? p.gender);
  if (p.age) self.push(`${p.age} tuổi`);
  if (p.occupation) self.push(p.occupation);
  if (self.length > 0) parts.push(`Người đăng: ${self.join(', ')}.`);

  // Ngân sách
  if (p.budget !== null && p.budget !== undefined) {
    const value = Number(p.budget);
    if (Number.isFinite(value) && value > 0) {
      parts.push(`Ngân sách ${(value / 1_000_000).toFixed(1)} triệu đồng/tháng.`);
    }
  }

  // Khu vực
  const area = [p.ward_name, p.district_name].filter(
    (x): x is string => typeof x === 'string' && x.trim().length > 0,
  );
  if (area.length > 0) parts.push(`Khu vực mong muốn: ${area.join(', ')}.`);

  // Mong muốn về bạn ở ghép
  const wants: string[] = [];
  if (p.preferred_gender) {
    const label = GENDER_VI[p.preferred_gender] ?? p.preferred_gender;
    if (p.preferred_gender !== 'any') wants.push(`giới tính ${label.toLowerCase()}`);
  }
  if (p.min_age && p.max_age) wants.push(`tuổi ${p.min_age}-${p.max_age}`);
  else if (p.min_age) wants.push(`từ ${p.min_age} tuổi`);
  else if (p.max_age) wants.push(`dưới ${p.max_age} tuổi`);
  if (wants.length > 0) parts.push(`Muốn ở ghép với người ${wants.join(', ')}.`);

  if (p.move_in_date) parts.push(`Dự kiến vào ở: ${fmtDate(p.move_in_date)}.`);

  if (p.habits && p.habits.trim()) parts.push(`Thói quen sinh hoạt: ${p.habits.trim()}.`);

  // Phòng hiện có (nếu hồ sơ gắn với một phòng)
  if (p.room) {
    const roomBits: string[] = [];
    const price = p.room.discount_price ?? p.room.original_price;
    if (price !== null && price !== undefined) {
      const v = Number(price);
      if (Number.isFinite(v) && v > 0) roomBits.push(`${(v / 1_000_000).toFixed(1)} triệu/tháng`);
    }
    if (p.room.area_size !== null && p.room.area_size !== undefined) {
      const a = Number(p.room.area_size);
      if (Number.isFinite(a) && a > 0) roomBits.push(`${fmtNum(a)} m2`);
    }
    if (p.room.ward_name) roomBits.push(p.room.ward_name);
    if (roomBits.length > 0) parts.push(`Phòng hiện có: ${roomBits.join(', ')}.`);
  }

  return parts.filter((x) => x.trim().length > 0).join('\n');
};

const hashText = (text: string): string =>
  createHash('sha256').update(PASSAGE_PREFIX + text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Sinh vector cho 1 hồ sơ
// ---------------------------------------------------------------------------

export type IndexStatus = 'indexed' | 'skipped' | 'unavailable' | 'missing' | 'empty' | 'disabled';

export interface IndexResult {
  request_id: number;
  status: IndexStatus;
  dim?: number;
  message?: string;
}

const fetchSource = (requestId: number) =>
  prisma.roommateRequests.findUnique({
    where: { request_id: requestId },
    select: {
      request_id: true,
      title: true,
      gender: true,
      preferred_gender: true,
      age: true,
      min_age: true,
      max_age: true,
      budget: true,
      occupation: true,
      habits: true,
      move_in_date: true,
      ward: { select: { ward_name: true } },
      room: {
        select: {
          original_price: true,
          discount_price: true,
          features: { select: { area_size: true } },
          address: { select: { ward: { select: { ward_name: true } } } },
        },
      },
      embedding: { select: { embedding_model: true, content_hash: true } },
    },
  });

/** Sinh (hoặc bỏ qua nếu không đổi) embedding cho một hồ sơ. */
export const indexRoommateEmbedding = async (
  requestId: number,
  force = false,
): Promise<IndexResult> => {
  const cfg = readConfig();
  if (!cfg.autoIndex && !force) return { request_id: requestId, status: 'disabled' };

  const row = await fetchSource(requestId);
  if (!row) return { request_id: requestId, status: 'missing' };

  const text = buildRoommateProfileText({
    title: row.title,
    gender: row.gender,
    preferred_gender: row.preferred_gender,
    age: row.age,
    min_age: row.min_age,
    max_age: row.max_age,
    budget: row.budget,
    occupation: row.occupation,
    habits: row.habits,
    move_in_date: row.move_in_date,
    ward_name: row.ward?.ward_name ?? null,
    district_name: null,
    room: row.room
      ? {
          original_price: row.room.original_price,
          discount_price: row.room.discount_price,
          area_size: row.room.features?.area_size ?? null,
          ward_name: row.room.address?.ward?.ward_name ?? null,
        }
      : null,
  });

  if (text.trim().length === 0) return { request_id: requestId, status: 'empty' };

  const hash = hashText(text);

  if (
    !force &&
    row.embedding?.content_hash === hash &&
    row.embedding.embedding_model === ROOMMATE_EMBEDDING_MODEL
  ) {
    return { request_id: requestId, status: 'skipped' };
  }

  const result = await embedTexts([text], 'passage', cfg.indexTimeoutMs);
  const vector = result?.vectors[0];
  if (!result || !Array.isArray(vector) || vector.length === 0) {
    return {
      request_id: requestId,
      status: 'unavailable',
      message: 'Embedding service không phản hồi (chạy: python tools/embedding_service.py)',
    };
  }

  const literal = toVectorLiteral(vector);

  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "RoommateEmbeddings"
      (request_id, embedding_model, dim, content_hash, embedding, created_at, updated_at)
    VALUES (${requestId}, ${ROOMMATE_EMBEDDING_MODEL}, ${vector.length}, ${hash}, ${literal}::vector, NOW(), NOW())
    ON CONFLICT (request_id) DO UPDATE SET
      embedding_model = EXCLUDED.embedding_model,
      dim             = EXCLUDED.dim,
      content_hash    = EXCLUDED.content_hash,
      embedding       = EXCLUDED.embedding,
      updated_at      = NOW()
  `);

  return { request_id: requestId, status: 'indexed', dim: vector.length };
};

// ---------------------------------------------------------------------------
// Hàng đợi trong tiến trình
// ---------------------------------------------------------------------------

const queue: number[] = [];
const queued = new Set<number>();
let draining = false;

const drainQueue = async (): Promise<void> => {
  if (draining) return;
  draining = true;
  try {
    while (queue.length > 0) {
      const requestId = queue.shift() as number;
      queued.delete(requestId);
      try {
        const res = await indexRoommateEmbedding(requestId);
        if (res.status === 'indexed') {
          console.log(`[roommate-embedding] đã nhúng hồ sơ #${requestId} (dim=${res.dim})`);
        } else if (res.status === 'unavailable') {
          console.warn(`[roommate-embedding] hồ sơ #${requestId} chưa nhúng được — cron sẽ thử lại`);
        }
      } catch (err) {
        console.error(
          `[roommate-embedding] lỗi khi nhúng hồ sơ #${requestId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } finally {
    draining = false;
  }
};

/** Xếp hàng nhúng embedding cho hồ sơ (không chặn request). */
export const scheduleRoommateEmbedding = (requestId: number): void => {
  if (!Number.isFinite(requestId) || requestId <= 0) return;
  if (!readConfig().autoIndex) return;
  if (queued.has(requestId)) return;

  queued.add(requestId);
  queue.push(requestId);
  void drainQueue();
};

// ---------------------------------------------------------------------------
// Chạy bù bằng cron
// ---------------------------------------------------------------------------

interface PendingRow {
  request_id: number;
}

export interface SyncSummary {
  missing: number;
  indexed: number;
  skipped: number;
  unavailable: number;
  failed: number;
}

let syncing = false;

export const syncRoommateEmbeddings = async (opts?: {
  missingLimit?: number;
  verifyLimit?: number;
}): Promise<SyncSummary> => {
  const summary: SyncSummary = {
    missing: 0,
    indexed: 0,
    skipped: 0,
    unavailable: 0,
    failed: 0,
  };

  if (!readConfig().autoIndex) return summary;
  if (syncing) return summary;
  syncing = true;

  try {
    const missingLimit = Math.max(1, opts?.missingLimit ?? 50);
    const verifyLimit = Math.max(0, opts?.verifyLimit ?? 20);

    const pending = await prisma.$queryRaw<PendingRow[]>(Prisma.sql`
      SELECT r.request_id
      FROM "RoommateRequests" r
      LEFT JOIN "RoommateEmbeddings" e ON e.request_id = r.request_id
      WHERE r."is_active" IS TRUE
        AND (
          e.request_id IS NULL
          OR e."embedding" IS NULL
          OR e.embedding_model IS DISTINCT FROM ${ROOMMATE_EMBEDDING_MODEL}
        )
      ORDER BY r.request_id
      LIMIT ${missingLimit}
    `);

    const stale =
      verifyLimit > 0
        ? await prisma.$queryRaw<PendingRow[]>(Prisma.sql`
            SELECT e.request_id
            FROM "RoommateEmbeddings" e
            JOIN "RoommateRequests" r ON r.request_id = e.request_id
            WHERE r."is_active" IS TRUE
              AND e."embedding" IS NOT NULL
              AND e.embedding_model = ${ROOMMATE_EMBEDDING_MODEL}
            ORDER BY e.updated_at ASC
            LIMIT ${verifyLimit}
          `)
        : [];

    summary.missing = pending.length;

    for (const { request_id } of [...pending, ...stale]) {
      try {
        const res = await indexRoommateEmbedding(request_id);
        if (res.status === 'indexed') summary.indexed++;
        else if (res.status === 'skipped') summary.skipped++;
        else if (res.status === 'unavailable') {
          summary.unavailable++;
          break; // service tắt -> dừng, không thử hết danh sách
        }
      } catch (err) {
        summary.failed++;
        console.error(
          `[roommate-embedding] cron lỗi ở hồ sơ #${request_id}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    if (summary.indexed > 0 || summary.failed > 0 || summary.unavailable > 0) {
      console.log(
        `[roommate-embedding] cron: thiếu ${summary.missing} | nhúng ${summary.indexed} | ` +
          `bỏ qua ${summary.skipped} | lỗi ${summary.failed} | service tắt ${summary.unavailable}`,
      );
    }

    return summary;
  } finally {
    syncing = false;
  }
};

/** Thống kê nhanh cho /roommate-match/health. */
export const roommateEmbeddingStats = async (): Promise<{
  profiles: number;
  indexed: number;
  pending: number;
  model_mismatch: number;
  model: string;
  auto_index: boolean;
}> => {
  const [row] = await prisma.$queryRaw<
    Array<{ profiles: bigint; indexed: bigint; missing: bigint; mismatch: bigint }>
  >(Prisma.sql`
    SELECT
      COUNT(*)::bigint AS profiles,
      COUNT(*) FILTER (
        WHERE e.request_id IS NOT NULL AND e."embedding" IS NOT NULL
      )::bigint AS indexed,
      COUNT(*) FILTER (
        WHERE e.request_id IS NULL OR e."embedding" IS NULL
      )::bigint AS missing,
      COUNT(*) FILTER (
        WHERE e.request_id IS NOT NULL
          AND e.embedding_model IS DISTINCT FROM ${ROOMMATE_EMBEDDING_MODEL}
      )::bigint AS mismatch
    FROM "RoommateRequests" r
    LEFT JOIN "RoommateEmbeddings" e ON e.request_id = r.request_id
    WHERE r."is_active" IS TRUE
  `);

  return {
    profiles: Number(row?.profiles ?? 0),
    indexed: Number(row?.indexed ?? 0),
    pending: Number(row?.missing ?? 0),
    model_mismatch: Number(row?.mismatch ?? 0),
    model: ROOMMATE_EMBEDDING_MODEL,
    auto_index: readConfig().autoIndex,
  };
};
