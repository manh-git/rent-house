/**
 * Chạy bù / nhúng lại embedding cho tin đăng (dùng service đang chạy trong RAM).
 *
 *   node --env-file=.env --import tsx scripts/reindex-embeddings.ts
 *   node --env-file=.env --import tsx scripts/reindex-embeddings.ts --limit 500
 *   node --env-file=.env --import tsx scripts/reindex-embeddings.ts --verify-all
 *
 * Khác `tools/embedding_pipeline.py`: script này KHÔNG nạp model trong tiến trình
 * Node mà gọi embedding service (port 8010), nên chạy nhanh (~5 tin/s sau khi
 * service đã warm) và có thể chạy song song với backend.
 *
 * - Mặc định: chỉ nhúng tin CHƯA có vector / sai model.
 * - `--verify-all`: kiểm tra content_hash của toàn bộ tin (nhúng lại tin đã đổi).
 */
import { PrismaClient } from '@prisma/client';
import {
  EMBEDDING_MODEL,
  syncPostEmbeddings,
  embeddingIndexStats,
} from '../src/search/post-embedding.service.js';

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx !== -1 ? Number(args[limitIdx + 1]) : 1000;
  const verifyAll = args.includes('--verify-all');

  console.log(`Model: ${EMBEDDING_MODEL}`);
  console.log(`Giới hạn: ${limit} | verify-all: ${verifyAll}`);

  const before = await embeddingIndexStats();
  console.log('Trước:', JSON.stringify(before));

  const summary = await syncPostEmbeddings({
    missingLimit: limit,
    verifyLimit: verifyAll ? limit : 0,
  });
  console.log('Kết quả:', JSON.stringify(summary));

  const after = await embeddingIndexStats();
  console.log('Sau  :', JSON.stringify(after));

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
