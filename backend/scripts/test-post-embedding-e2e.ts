/**
 * E2E: đăng tin qua đúng service của app -> embedding có tự sinh không?
 *
 *   node --env-file=.env --import tsx scripts/test-post-embedding-e2e.ts
 *
 * Cần: backend không bắt buộc, nhưng embedding service phải chạy
 *       (python tools/embedding_service.py).
 *
 * Script tạo 1 tin thật (không ảnh), chờ embedding xuất hiện, kiểm tra
 * content_hash, rồi XÓA tin đó để DB về nguyên trạng.
 */
import { PrismaClient } from '@prisma/client';
import { createPostRoom, deletePostRoom } from '../src/post_rooms/services/room.services.js';

const prisma = new PrismaClient();

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}`);
  if (!ok) failures++;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const owner = await prisma.users.findFirst({ where: { role_id: 2 }, orderBy: { user_id: 'asc' } });
  if (!owner) throw new Error('Không có user role 2');

  const ward = await prisma.wards.findFirst({ where: { ward_name: 'Phường Cầu Giấy' } });
  if (!ward) throw new Error('Không có phường để test');

  const stamp = Date.now();
  const title = `[TEST EMBEDDING] Phòng 25m2 có ban công ${stamp}`;
  const content =
    'Phòng test tự động, 25m2, có ban công, wifi, điều hoà, chỗ để xe, ' +
    'cách Đại học Quốc gia 500m, giá 3 triệu/tháng.';

  console.log('=== Tạo tin qua createPostRoom ===');
  const created = await createPostRoom(owner.user_id, {
    original_price: 3000000,
    discount_price: 0,
    address: {
      ward_name: ward.ward_name,
      detail: 'Số 1 test, Cầu Giấy',
      lat: 21.0333,
      lng: 105.7906,
    },
    post: { title, content, post_type: 'rent' },
    features: {
      area_size: 25,
      bedrooms: 1,
      bathrooms: 1,
      floors: 3,
      has_wifi: true,
      has_air_con: true,
      has_parking: true,
      furnished: true,
      has_balcony: true,
      neighborhood_safety_score: 5,
    },
  } as never);

  const postId = created.data.post.post_id;
  console.log(`   post_id = ${postId}`);

  let row: { content_hash: string | null; dim: number | null } | undefined;
  for (let i = 0; i < 60; i++) {
    const rows = await prisma.$queryRaw<Array<{ content_hash: string | null; dim: number | null }>>`
      SELECT content_hash, dim FROM "PostEmbeddings" WHERE post_id = ${postId}
    `;
    row = rows[0];
    if (row) break;
    await sleep(500);
  }

  check(!!row, 'embedding được tạo tự động sau khi đăng tin');
  check(row?.dim === 384, `dim = ${row?.dim}`);
  check(typeof row?.content_hash === 'string' && row.content_hash.length === 64, 'content_hash được lưu');

  // Vector phải tìm được chính nó với cosine ~1
  const [{ sim }] = await prisma.$queryRaw<Array<{ sim: number }>>`
    SELECT 1 - (e."embedding" <=> e."embedding") AS sim
    FROM "PostEmbeddings" e WHERE e.post_id = ${postId}
  `;
  check(Number(sim) > 0.99, `vector hợp lệ (cosine=${Number(sim).toFixed(4)})`);

  console.log('\n=== Xóa tin (kiểm tra cascade) ===');
  const roomId = created.data.room.room_id;
  await deletePostRoom(owner.user_id, roomId);

  const [{ n }] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "PostEmbeddings" WHERE post_id = ${postId}
  `;
  check(n === 0, 'embedding bị xóa theo tin (ON DELETE CASCADE)');

  const [{ posts }] = await prisma.$queryRaw<Array<{ posts: number }>>`
    SELECT count(*)::int AS posts FROM "Posts"
  `;
  console.log(`   Posts còn lại: ${posts}`);

  console.log(`\n${failures === 0 ? 'TẤT CẢ PASS' : `${failures} MỤC FAIL`}`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
