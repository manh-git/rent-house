/**
 * E2E LUẬT ẢNH AI: đăng bài qua `createPostRoom` (đúng luồng app).
 *
 *   node --env-file=.env --import tsx scripts/test-ai-image-rules-e2e.ts
 *
 * Kiểm tra:
 *   1. Bài có 1 ảnh thật + 1 ảnh AI -> ĐĂNG THÀNH CÔNG, ảnh AI được lưu kèm
 *      nhãn (Media.ai_detected = true), Posts.has_ai_images = true.
 *   2. Bài chỉ có ảnh AI -> NÉM AiImageRejectionError, KHÔNG tạo bài,
 *      và có thông báo lỗi ai_image_rejected cho người dùng.
 *
 * Bài test được xóa sau khi kiểm tra xong.
 */
process.env.PORT = '0';
process.env.IMAGE_HASH_DB = 'data/.image_hashes.e2e.json';

import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const { createPostRoom, deletePostRoom } = await import('../src/post_rooms/services/room.services.js');
const { AiImageRejectionError } = await import('../src/post_rooms/services/image-moderation.service.js');

const prisma = new PrismaClient();
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const HASH_DB = path.join(PROJECT_ROOT, 'data', '.image_hashes.e2e.json');
const PORT = 8914;

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}`);
  if (!ok) failures++;
};

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg' };

function startStaticServer(): Promise<ReturnType<typeof createServer>> {
  const server = createServer((req, res) => {
    const rel = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/').replace(/^\/+/, '');
    const filePath = path.join(PROJECT_ROOT, rel);
    readFile(filePath)
      .then((buf) => {
        res.setHeader(
          'Content-Type',
          MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        );
        res.end(buf);
      })
      .catch(() => {
        res.statusCode = 404;
        res.end('not found');
      });
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const url = (rel: string) => `http://127.0.0.1:${PORT}/${rel}`;
const AI_1 = url('data/ai_metadata_test/07_sharp_sd_real.png');
const AI_2 = url('data/ai_metadata_test/08_sharp_sd_real2.png');
const REAL_1 = url('data/image/12.jpg');

async function main() {
  const server = await startStaticServer();
  console.log(`Static server: http://127.0.0.1:${PORT}\n`);
  // Moc thoi gian de don sach moi thong bao do test tao ra
  const testStartedAt = new Date();

  const owner = await prisma.users.findFirst({
    where: { role_id: 2 },
    orderBy: { user_id: 'asc' },
    select: { user_id: true },
  });
  if (!owner) throw new Error('Không có user role 2');

  const ward = await prisma.wards.findFirst({ where: { ward_name: 'Phường Cầu Giấy' } });
  if (!ward) throw new Error('Không có phường để test');

  const baseDto = (title: string) => ({
    original_price: 3000000,
    discount_price: 0,
    address: {
      ward_name: ward.ward_name,
      detail: 'Số 1 test AI, Cầu Giấy',
      lat: 21.0333,
      lng: 105.7906,
    },
    post: { title, content: 'Bài test luật ảnh AI, 25m2, có ban công, wifi, 3 triệu/tháng.', post_type: 'rent' },
    features: { area_size: 25, bedrooms: 1, bathrooms: 1, has_wifi: true, has_balcony: true },
  });

  const notifIds: number[] = [];
  let createdRoomId: number | null = null;

  try {
    // ── 1. Ảnh thật + ảnh AI -> đăng được, ảnh AI có nhãn ──
    console.log('=== 1. Đăng bài: 1 ảnh thật + 1 ảnh AI ===');
    await writeFile(HASH_DB, '[]', 'utf8');

    const ok = await createPostRoom(owner.user_id, {
      ...baseDto(`[TEST AI LABEL] ${Date.now()}`),
      image_urls: [REAL_1, AI_1],
    } as never);

    createdRoomId = ok.data.room.room_id;
    const postId = ok.data.post.post_id;
    console.log(`   post_id=${postId} | message: ${ok.message}`);
    console.log(`   labeled_ai_count=${ok.data.labeled_ai_count} has_ai_images=${ok.data.has_ai_images}`);

    check(ok.data.labeled_ai_count === 1, 'response báo đã gán nhãn 1 ảnh AI');
    check(ok.data.has_ai_images === true, 'response has_ai_images = true');
    if (typeof ok.data.removed_ai_count === 'number') {
      check(false, 'KHÔNG còn trường removed_ai_count (ảnh AI không bị xóa)');
    }

    const post = await prisma.posts.findUnique({
      where: { post_id: postId },
      select: { has_ai_images: true, media: { select: { file_url: true, ai_declared: true, ai_detected: true } } },
    });
    console.log(
      `   DB: has_ai_images=${post?.has_ai_images} media=${post?.media.map((m) => `${m.ai_detected ? 'AI' : 'REAL'}/${m.ai_declared ? 'declared' : 'auto'}`).join(', ')}`,
    );
    check(post?.has_ai_images === true, 'DB: Posts.has_ai_images = true');
    check(post?.media.length === 2, 'DB: lưu đủ 2 ảnh (ảnh AI không bị xóa)');
    check(
      post?.media.some((m) => m.ai_detected && !m.ai_declared) === true,
      'DB: ảnh AI có nhãn tự động (ai_detected=true)',
    );

    // ── 2. Chỉ ảnh AI -> hủy bài + thông báo ──
    console.log('\n=== 2. Đăng bài: toàn bộ ảnh là AI ===');
    await writeFile(HASH_DB, '[]', 'utf8');

    const before = await prisma.posts.count();
    let caught: any = null;
    try {
      await createPostRoom(owner.user_id, {
        ...baseDto(`[TEST ALL AI] ${Date.now()}`),
        image_urls: [AI_1, AI_2],
      } as never);
    } catch (err) {
      caught = err;
    }

    check(caught instanceof AiImageRejectionError, 'ném AiImageRejectionError');
    check(caught?.allImagesAreAi === true, 'allImagesAreAi = true');
    console.log(`   message: ${caught?.message}`);
    check(
      typeof caught?.message === 'string' && /TẤT CẢ 2 ảnh đều do AI tạo/.test(caught.message),
      'thông điệp nêu rõ toàn bộ ảnh là AI',
    );

    const after = await prisma.posts.count();
    check(before === after, `KHÔNG tạo bài mới (${before} -> ${after})`);

    const notifId = caught?.notifId;
    check(typeof notifId === 'number', 'có notif_id trong lỗi');
    if (typeof notifId === 'number') {
      notifIds.push(notifId);
      const notif = await prisma.notifications.findUnique({ where: { notif_id: notifId } });
      console.log(`   thông báo: [${notif?.type}] ${notif?.title}`);
      check(notif?.type === 'ai_image_rejected', 'thông báo loại ai_image_rejected');
      check(
        JSON.stringify(notif?.data ?? {}).includes('"ai_rejected":true'),
        'data có ai_rejected = true',
      );
    }
  } finally {
    if (createdRoomId !== null) {
      await deletePostRoom(owner.user_id, createdRoomId).catch(() => undefined);
      console.log(`\nĐã xóa bài test (room_id=${createdRoomId}).`);
    }
    if (notifIds.length > 0) {
      await prisma.notifications.deleteMany({ where: { notif_id: { in: notifIds } } });
      console.log(`Đã xóa ${notifIds.length} thông báo do test tạo.`);
    }
    // Dọn cả các thông báo (vd: ai_image_labeled) không được thu thập ở trên
    const extra = await prisma.notifications.deleteMany({
      where: { user_id: owner.user_id, created_at: { gte: testStartedAt } },
    });
    if (extra.count > 0) console.log(`Đã xóa thêm ${extra.count} thông báo test còn sót.`);
    server.close();
    await prisma.$disconnect();
  }

  console.log(`\n${failures === 0 ? 'TẤT CẢ PASS' : `${failures} MỤC FAIL`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
