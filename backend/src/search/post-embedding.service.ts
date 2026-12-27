/**
 * Tự động sinh & lưu embedding cho tin đăng — không cần chạy tay
 * `python tools/embedding_pipeline.py` nữa.
 *
 * Ba đường kích hoạt:
 *   1. Tạo tin mới   (createPostRoom)  -> schedulePostEmbedding(post_id)
 *   2. Sửa tin       (updatePostRoom)  -> schedulePostEmbedding(post_id)
 *   3. Cron chạy bù  (mỗi 5 phút)      -> syncPostEmbeddings()
 *      - tin chưa có vector (service tắt lúc đăng tin)
 *      - tin có vector của model khác
 *      - quét luân phiên vài tin cũ để phát hiện nội dung đã đổi
 *
 * Văn bản đưa vào model giống hệt `tools/embedding_pipeline.py::build_text`
 * để vector sinh từ backend và từ pipeline nằm cùng một không gian.
 * Tiền tố E5 `passage: ` do embedding service thêm vào.
 *
 * Nếu embedding service không chạy, hàm ghi trả `unavailable` và KHÔNG ném lỗi
 * (đăng tin vẫn thành công). Cron sẽ nhặt lại sau.
 */
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { embedTexts, toVectorLiteral } from './embedding.client.js';

const prisma = new PrismaClient();

/** Model lưu vào cột `PostEmbeddings.embedding_model` (định danh chuẩn HuggingFace). */
export const EMBEDDING_MODEL = 'intfloat/multilingual-e5-small';

/**
 * Tiền tố E5 cho tài liệu. Phải khớp `PASSAGE_PREFIX` trong
 * `tools/embedding_pipeline.py` — pipeline tính `content_hash` trên chuỗi
 * ĐÃ có tiền tố này, nên backend phải làm y hệt để so hash chính xác.
 */
const PASSAGE_PREFIX = 'passage: ';

const readConfig = () => ({
  /** Bật/tắt tự động nhúng khi có tin mới. Cron vẫn chạy theo cờ này. */
  autoIndex: (process.env.EMBEDDING_AUTO_INDEX ?? 'true').toLowerCase() !== 'false',
  /** Timeout riêng cho luồng ghi (model chạy CPU nên rộng hơn luồng đọc). */
  indexTimeoutMs: Number(process.env.EMBEDDING_INDEX_TIMEOUT_MS ?? 15000),
});

// ---------------------------------------------------------------------------
// Dựng văn bản (khớp build_text bên Python)
// ---------------------------------------------------------------------------

interface FeatureSource {
  area_size: Prisma.Decimal | null;
  bedrooms: number | null;
  bathrooms: number | null;
  floors: number | null;
  has_wifi: boolean;
  has_air_con: boolean;
  has_parking: boolean;
  furnished: boolean | null;
  has_balcony: boolean | null;
  neighborhood_safety_score: number | null;
}

export interface PassageSource {
  title: string | null;
  content: string | null;
  post_type: string | null;
  address_detail: string | null;
  ward_name: string | null;
  original_price: Prisma.Decimal | null;
  discount_price: Prisma.Decimal | null;
  features: FeatureSource | null;
}

/** `:g` của Python cho các giá trị thực tế (25 -> "25", 25.5 -> "25.5"). */
const fmtNum = (n: number): string =>
  Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));

export const buildPassageText = (p: PassageSource): string => {
  const parts: string[] = [];

  if (p.title && p.title.trim()) parts.push(p.title);
  if (p.content && p.content.trim()) parts.push(p.content);

  const location = [p.address_detail, p.ward_name]
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .join(', ');
  if (location) parts.push(`Địa chỉ: ${location}.`);

  const f = p.features;
  const facts: string[] = [];
  if (f) {
    if (f.area_size !== null) {
      const area = Number(f.area_size);
      if (Number.isFinite(area) && area > 0) facts.push(`diện tích ${fmtNum(area)} m2`);
    }
    if (f.bedrooms) facts.push(`${f.bedrooms} phòng ngủ`);
    if (f.bathrooms) facts.push(`${f.bathrooms} phòng tắm`);
    if (f.floors) facts.push(`tầng ${f.floors}`);
  }
  if (facts.length > 0) parts.push(`Thông số: ${facts.join(', ')}.`);

  const price = p.discount_price ?? p.original_price;
  if (price !== null && price !== undefined) {
    const value = Number(price);
    if (Number.isFinite(value) && value > 0) {
      parts.push(`Giá thuê ${(value / 1_000_000).toFixed(1)} triệu đồng/tháng.`);
    }
  }

  const amenities: string[] = [];
  if (f) {
    if (f.has_wifi) amenities.push('wifi');
    if (f.has_air_con) amenities.push('điều hoà');
    if (f.has_parking) amenities.push('chỗ để xe');
    if (f.furnished) amenities.push('nội thất');
    if (f.has_balcony) amenities.push('ban công');
  }
  if (amenities.length > 0) parts.push(`Tiện ích: ${amenities.join(', ')}.`);

  if (f?.neighborhood_safety_score) {
    parts.push(`An ninh khu vực: ${f.neighborhood_safety_score}/5.`);
  }

  if (p.post_type && p.post_type.trim()) parts.push(`Loại tin: ${p.post_type}.`);

  return parts.filter((x) => x.trim().length > 0).join('\n');
};

const contentHash = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Sinh vector cho 1 tin
// ---------------------------------------------------------------------------

export type IndexStatus = 'indexed' | 'skipped' | 'unavailable' | 'missing' | 'empty' | 'disabled';

export interface IndexResult {
  post_id: number;
  status: IndexStatus;
  dim?: number;
  message?: string;
}

const fetchSource = (postId: number) =>
  prisma.posts.findUnique({
    where: { post_id: postId },
    select: {
      post_id: true,
      title: true,
      content: true,
      post_type: true,
      embedding: { select: { embedding_model: true, content_hash: true } },
      room: {
        select: {
          original_price: true,
          discount_price: true,
          address: {
            select: { detail: true, ward: { select: { ward_name: true } } },
          },
          features: {
            select: {
              area_size: true,
              bedrooms: true,
              bathrooms: true,
              floors: true,
              has_wifi: true,
              has_air_con: true,
              has_parking: true,
              furnished: true,
              has_balcony: true,
              neighborhood_safety_score: true,
            },
          },
        },
      },
    },
  });

/**
 * Sinh (hoặc bỏ qua nếu không đổi) embedding cho một tin đăng.
 *
 * @param postId  post_id cần nhúng
 * @param force   true = bỏ qua kiểm tra content_hash (dùng khi đổi model)
 */
export const indexPostEmbedding = async (
  postId: number,
  force = false,
): Promise<IndexResult> => {
  const cfg = readConfig();
  if (!cfg.autoIndex && !force) return { post_id: postId, status: 'disabled' };

  const post = await fetchSource(postId);
  if (!post) return { post_id: postId, status: 'missing' };

  const text = buildPassageText({
    title: post.title,
    content: post.content,
    post_type: post.post_type,
    address_detail: post.room.address?.detail ?? null,
    ward_name: post.room.address?.ward?.ward_name ?? null,
    original_price: post.room.original_price,
    discount_price: post.room.discount_price,
    features: post.room.features,
  });

  if (text.trim().length === 0) return { post_id: postId, status: 'empty' };

  const hash = contentHash(PASSAGE_PREFIX + text);

  // Nội dung không đổi -> không gọi model (tiết kiệm CPU)
  if (
    !force &&
    post.embedding?.content_hash === hash &&
    post.embedding.embedding_model === EMBEDDING_MODEL
  ) {
    return { post_id: postId, status: 'skipped' };
  }

  const result = await embedTexts([text], 'passage', cfg.indexTimeoutMs);
  const vector = result?.vectors[0];
  if (!result || !Array.isArray(vector) || vector.length === 0) {
    return {
      post_id: postId,
      status: 'unavailable',
      message: 'Embedding service không phản hồi (chạy: python tools/embedding_service.py)',
    };
  }

  const literal = toVectorLiteral(vector);

  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "PostEmbeddings"
      (post_id, embedding_model, dim, content_hash, embedding, created_at, updated_at)
    VALUES (${postId}, ${EMBEDDING_MODEL}, ${vector.length}, ${hash}, ${literal}::vector, NOW(), NOW())
    ON CONFLICT (post_id) DO UPDATE SET
      embedding_model = EXCLUDED.embedding_model,
      dim             = EXCLUDED.dim,
      content_hash    = EXCLUDED.content_hash,
      embedding       = EXCLUDED.embedding,
      updated_at      = NOW()
  `);

  return { post_id: postId, status: 'indexed', dim: vector.length };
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
      const postId = queue.shift() as number;
      queued.delete(postId);
      try {
        const res = await indexPostEmbedding(postId);
        if (res.status === 'indexed') {
          console.log(`[embedding] đã nhúng tin #${postId} (dim=${res.dim})`);
        } else if (res.status === 'unavailable') {
          console.warn(`[embedding] tin #${postId} chưa nhúng được — cron sẽ thử lại`);
        }
      } catch (err) {
        console.error(
          `[embedding] lỗi khi nhúng tin #${postId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } finally {
    draining = false;
  }
};

/**
 * Xếp hàng nhúng embedding cho tin đăng (không chặn request).
 * An toàn khi gọi nhiều lần cho cùng post_id.
 */
export const schedulePostEmbedding = (postId: number): void => {
  if (!Number.isFinite(postId) || postId <= 0) return;
  if (!readConfig().autoIndex) return;
  if (queued.has(postId)) return;

  queued.add(postId);
  queue.push(postId);
  void drainQueue();
};

// ---------------------------------------------------------------------------
// Chạy bù bằng cron
// ---------------------------------------------------------------------------

interface PendingRow {
  post_id: number;
}

export interface SyncSummary {
  missing: number;
  indexed: number;
  skipped: number;
  unavailable: number;
  failed: number;
}

/** Cờ chống chạy chồng (cron 5 phút + lượt chạy bù lúc khởi động). */
let syncing = false;

/**
 * Chạy bù embedding:
 *   - `missingLimit`: số tin chưa có vector / sai model đem nhúng ngay.
 *   - `verifyLimit` : số tin cũ được kiểm tra lại content_hash (quét luân phiên),
 *                     phát hiện trường hợp sửa tin lúc service đang tắt.
 */
export const syncPostEmbeddings = async (opts?: {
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

  // Tránh 2 lượt chạy chồng nhau (cron 5 phút + lần chạy bù lúc khởi động)
  if (syncing) {
    console.log('[embedding] bỏ qua lượt đồng bộ vì lượt trước chưa xong');
    return summary;
  }
  syncing = true;

  try {
    return await runSync(summary, opts);
  } finally {
    syncing = false;
  }
};

const runSync = async (
  summary: SyncSummary,
  opts?: { missingLimit?: number; verifyLimit?: number },
): Promise<SyncSummary> => {
  const missingLimit = Math.max(1, opts?.missingLimit ?? 50);
  const verifyLimit = Math.max(0, opts?.verifyLimit ?? 20);

  const pending = await prisma.$queryRaw<PendingRow[]>(Prisma.sql`
    SELECT p.post_id
    FROM "Posts" p
    LEFT JOIN "PostEmbeddings" e ON e.post_id = p.post_id
    WHERE e.post_id IS NULL
       OR e."embedding" IS NULL
       OR e.embedding_model IS DISTINCT FROM ${EMBEDDING_MODEL}
    ORDER BY p.post_id
    LIMIT ${missingLimit}
  `);

  const stale = verifyLimit > 0
    ? await prisma.$queryRaw<PendingRow[]>(Prisma.sql`
        SELECT e.post_id
        FROM "PostEmbeddings" e
        JOIN "Posts" p ON p.post_id = e.post_id
        WHERE e."embedding" IS NOT NULL
          AND e.embedding_model = ${EMBEDDING_MODEL}
        ORDER BY e.updated_at ASC
        LIMIT ${verifyLimit}
      `)
    : [];

  summary.missing = pending.length;

  const targets = [
    ...pending.map((r) => r.post_id),
    ...stale.map((r) => r.post_id),
  ];

  for (const postId of targets) {
    try {
      const res = await indexPostEmbedding(postId);
      if (res.status === 'indexed') summary.indexed++;
      else if (res.status === 'skipped') summary.skipped++;
      else if (res.status === 'unavailable') {
        summary.unavailable++;
        // Service đang tắt -> dừng luôn, không thử 50 tin còn lại
        break;
      }
    } catch (err) {
      summary.failed++;
      console.error(
        `[embedding] cron lỗi ở tin #${postId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (summary.indexed > 0 || summary.failed > 0 || summary.unavailable > 0) {
    console.log(
      `[embedding] cron: thiếu vector ${summary.missing} | nhúng ${summary.indexed} | ` +
        `bỏ qua ${summary.skipped} | lỗi ${summary.failed} | service tắt ${summary.unavailable}`,
    );
  }

  return summary;
};

/** Thống kê nhanh cho /search/health. */
export const embeddingIndexStats = async (): Promise<{
  posts: number;
  indexed: number;
  pending: number;
  model_mismatch: number;
  model: string;
  auto_index: boolean;
}> => {
  const [row] = await prisma.$queryRaw<
    Array<{ posts: bigint; indexed: bigint; missing: bigint; mismatch: bigint }>
  >(Prisma.sql`
    SELECT
      COUNT(*)::bigint AS posts,
      COUNT(*) FILTER (
        WHERE e.post_id IS NOT NULL AND e."embedding" IS NOT NULL
      )::bigint AS indexed,
      COUNT(*) FILTER (
        WHERE e.post_id IS NULL OR e."embedding" IS NULL
      )::bigint AS missing,
      COUNT(*) FILTER (
        WHERE e.post_id IS NOT NULL
          AND e.embedding_model IS DISTINCT FROM ${EMBEDDING_MODEL}
      )::bigint AS mismatch
    FROM "Posts" p
    LEFT JOIN "PostEmbeddings" e ON e.post_id = p.post_id
  `);

  const posts = Number(row?.posts ?? 0);
  const indexed = Number(row?.indexed ?? 0);
  const missing = Number(row?.missing ?? 0);
  const mismatch = Number(row?.mismatch ?? 0);

  return {
    posts,
    indexed,
    pending: missing,
    model_mismatch: mismatch,
    model: EMBEDDING_MODEL,
    auto_index: readConfig().autoIndex,
  };
};
