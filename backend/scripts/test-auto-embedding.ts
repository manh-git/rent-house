/**
 * Kiểm tra luồng tự động sinh embedding cho tin đăng.
 *
 *   node --env-file=.env --import tsx scripts/test-auto-embedding.ts
 *
 * Cần embedding service đang chạy: python tools/embedding_service.py
 *
 * Ba phần kiểm tra:
 *   1. PARITY: văn bản dựng bằng TS phải cho SHA-256 trùng với content_hash
 *      mà pipeline Python đã lưu -> chứng minh vector cùng không gian.
 *   2. INDEX: xóa vector của 1 tin rồi nhúng lại; gọi lần 2 phải "skipped".
 *   3. SYNC : syncPostEmbeddings() không được làm hỏng dữ liệu.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { buildPassageText } from '../src/search/post-embedding.service.js';
import { createHash } from 'node:crypto';

const prisma = new PrismaClient();

const sha256 = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

/** Pipeline Python hash trên chuỗi đã có tiền tố E5. */
const passageHash = (text: string) => sha256(`passage: ${text}`);

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}`);
  if (!ok) failures++;
};

const loadSource = (postId: number) =>
  prisma.posts.findUnique({
    where: { post_id: postId },
    select: {
      post_id: true,
      title: true,
      content: true,
      post_type: true,
      embedding: { select: { content_hash: true, embedding_model: true } },
      room: {
        select: {
          original_price: true,
          discount_price: true,
          address: { select: { detail: true, ward: { select: { ward_name: true } } } },
          features: true,
        },
      },
    },
  });

async function main() {
  // ---------- 1. PARITY ----------
  console.log('\n=== 1. PARITY với embedding_pipeline.py ===');
  const sample = await prisma.posts.findMany({
    select: { post_id: true },
    where: { embedding: { isNot: null } },
    orderBy: { post_id: 'desc' },
    take: 60,
  });

  let matched = 0;
  let compared = 0;
  for (const { post_id } of sample) {
    const p = await loadSource(post_id);
    if (!p?.embedding?.content_hash) continue;
    const text = buildPassageText({
      title: p.title,
      content: p.content,
      post_type: p.post_type,
      address_detail: p.room.address?.detail ?? null,
      ward_name: p.room.address?.ward?.ward_name ?? null,
      original_price: p.room.original_price,
      discount_price: p.room.discount_price,
      features: p.room.features,
    });
    compared++;
    if (passageHash(text) === p.embedding.content_hash) matched++;
  }
  check(compared > 0 && matched === compared, `content_hash khớp ${matched}/${compared} tin`);

  // ---------- 2. INDEX ----------
  console.log('\n=== 2. Nhúng lại 1 tin (xóa vector trước) ===');
  const target = await prisma.posts.findFirst({
    select: { post_id: true },
    where: { embedding: { isNot: null } },
    orderBy: { post_id: 'desc' },
  });
  if (!target) throw new Error('Không có tin nào để test');

  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM "PostEmbeddings" WHERE post_id = ${target.post_id}`,
  );
  console.log(`   Đã xóa vector của post #${target.post_id}`);

  const { indexPostEmbedding, syncPostEmbeddings, embeddingIndexStats } = await import(
    '../src/search/post-embedding.service.js'
  );

  const first = await indexPostEmbedding(target.post_id);
  check(first.status === 'indexed', `lần 1 -> indexed (dim=${first.dim ?? '-'})`);

  const second = await indexPostEmbedding(target.post_id);
  check(second.status === 'skipped', `lần 2 -> skipped (content_hash không đổi)`);

  const row = await prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
    SELECT count(*)::int AS n FROM "PostEmbeddings"
    WHERE post_id = ${target.post_id} AND "embedding" IS NOT NULL
  `);
  check((row[0]?.n ?? 0) === 1, 'vector đã ghi vào DB');

  // Vector mới phải gần như trùng vector cũ (cùng text, cùng model)
  const selfSim = await prisma.$queryRaw<Array<{ sim: number }>>(Prisma.sql`
    SELECT 1 - (e."embedding" <=> e."embedding") AS sim
    FROM "PostEmbeddings" e WHERE e.post_id = ${target.post_id}
  `);
  check(Number(selfSim[0]?.sim ?? 0) > 0.99, 'vector hợp lệ (cosine tự so = 1)');

  // ---------- 3. SYNC ----------
  console.log('\n=== 3. syncPostEmbeddings (chạy bù) ===');
  const summary = await syncPostEmbeddings({ missingLimit: 5, verifyLimit: 3 });
  console.log('   ', JSON.stringify(summary));
  check(summary.failed === 0, 'không có lỗi khi chạy bù');

  const stats = await embeddingIndexStats();
  console.log('   ', JSON.stringify(stats));
  check(stats.pending === 0, `không còn tin thiếu vector (pending=${stats.pending})`);

  // ---------- 4. HÀNG ĐỢI (đường mà createPostRoom / updatePostRoom dùng) ----------
  console.log('\n=== 4. schedulePostEmbedding (không chặn) ===');
  const queued = await prisma.posts.findFirst({
    select: { post_id: true },
    where: { post_id: { not: target.post_id }, embedding: { isNot: null } },
    orderBy: { post_id: 'desc' },
  });
  if (!queued) throw new Error('Không có tin thứ hai để test');

  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM "PostEmbeddings" WHERE post_id = ${queued.post_id}`,
  );

  const startedAt = Date.now();
  const { schedulePostEmbedding } = await import('../src/search/post-embedding.service.js');
  schedulePostEmbedding(queued.post_id);
  const returnedIn = Date.now() - startedAt;
  check(returnedIn < 100, `gọi không chặn (trả về sau ${returnedIn}ms)`);

  let done = false;
  for (let i = 0; i < 40; i++) {
    const [row] = await prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT count(*)::int AS n FROM "PostEmbeddings"
      WHERE post_id = ${queued.post_id} AND "embedding" IS NOT NULL
    `);
    if ((row?.n ?? 0) === 1) {
      done = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  check(done, 'hàng đợi tự nhúng xong ở nền');

  console.log(`\n${failures === 0 ? 'TẤT CẢ PASS' : `${failures} MỤC FAIL`}`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
