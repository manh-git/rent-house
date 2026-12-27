/**
 * Kiểm thử LUẬT ẢNH AI mới (2026-11-04):
 *   - Ảnh do AI tạo -> TỰ ĐỘNG GÁN NHÃN và GIỮ LẠI.
 *   - Toàn bộ ảnh đều AI -> HỦY bài + tạo thông báo lỗi cho người dùng.
 *
 *   node --env-file=.env --import tsx scripts/test-ai-image-rules.ts
 *
 * Script dựng static server cho thư mục data/ để validator tải ảnh qua HTTP
 * (đúng luồng thật: backend chỉ nhận URL), và dùng file hash riêng để không
 * đụng dữ liệu chống trùng thật. Thông báo do test tạo ra sẽ được xóa cuối.
 *
 * Ảnh test:
 *   - data/ai_metadata_test/07_sharp_sd_real.png  (nét + metadata Stable Diffusion)
 *   - data/ai_metadata_test/08_sharp_sd_real2.png (nét + metadata Stable Diffusion)
 *   - data/image/12.jpg, 13.jpg                   (ảnh thật)
 * Sinh lại ảnh AI nét bằng: python tools/generate_ai_sharp_test_images.py
 */
process.env.PORT = '0'; // tránh giành cổng 3000 với backend đang chạy
process.env.IMAGE_HASH_DB = 'data/.image_hashes.test.json';

import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const { moderatePostImages } = await import('../src/post_rooms/services/image-moderation.service.js');

const prisma = new PrismaClient();
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const HASH_DB = path.join(PROJECT_ROOT, 'data', '.image_hashes.test.json');
const PORT = 8912;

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
    if (!filePath.startsWith(PROJECT_ROOT)) {
      res.statusCode = 403;
      res.end('forbidden');
      return;
    }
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

/** Xóa CSDL hash trước mỗi kịch bản để tránh bị coi là trùng lặp. */
const resetHashDb = () => writeFile(HASH_DB, '[]', 'utf8');

const url = (rel: string) => `http://127.0.0.1:${PORT}/${rel}`;

const AI_1 = url('data/ai_metadata_test/07_sharp_sd_real.png');
const AI_2 = url('data/ai_metadata_test/08_sharp_sd_real2.png');
const REAL_1 = url('data/image/12.jpg');
const REAL_2 = url('data/image/13.jpg');

async function main() {
  const server = await startStaticServer();
  console.log(`Static server: http://127.0.0.1:${PORT}`);
  console.log(`Hash DB test : ${HASH_DB}\n`);

  const owner = await prisma.users.findFirst({
    where: { role_id: 2 },
    orderBy: { user_id: 'asc' },
    select: { user_id: true },
  });
  if (!owner) throw new Error('Không có user role 2');
  const userId = owner.user_id;
  const notifIds: number[] = [];

  const collect = (id: number | null) => {
    if (typeof id === 'number') notifIds.push(id);
  };

  try {
    // ── A. Ảnh thật + ảnh AI KHÔNG khai báo ──
    console.log('=== A. Ảnh thật + ảnh AI (không khai báo) ===');
    await resetHashDb();
    const a = await moderatePostImages(userId, [REAL_1, AI_1]);
    collect(a.aiNotifId);
    console.log(
      `   media=${a.media.length} labeledAi=${a.labeledAiImages.length} hasAi=${a.hasAiImages} ` +
        `allAi=${a.allImagesAreAi} reject=${a.rejectPost} rejected=${a.rejected.length}`,
    );
    if (a.rejected.length > 0) {
      console.log('   ảnh bị loại:', a.rejected.map((r) => `${r.url} -> ${r.reasons.join('; ')}`));
    }
    check(a.rejectPost === false, 'bài vẫn được đăng');
    check(a.media.length === 2, 'giữ lại cả 2 ảnh');
    check(a.labeledAiImages.length === 1, 'phát hiện đúng 1 ảnh AI');
    check(a.hasAiImages === true, 'Posts.has_ai_images = true');
    check(
      a.media.some((m) => m.ai_detected && !m.ai_declared),
      'ảnh AI được gán nhãn tự động (ai_detected=true)',
    );
    check(a.allImagesAreAi === false, 'không phải toàn bộ ảnh AI');

    if (a.aiNotifId) {
      const notif = await prisma.notifications.findUnique({ where: { notif_id: a.aiNotifId } });
      check(notif?.type === 'ai_image_labeled', `thông báo loại = ${notif?.type} (gán nhãn)`);
    } else {
      check(false, 'có thông báo gán nhãn ảnh AI');
    }

    // ── B. Toàn bộ ảnh là AI (không khai báo) ──
    console.log('\n=== B. Toàn bộ ảnh là AI ===');
    await resetHashDb();
    const b = await moderatePostImages(userId, [AI_1, AI_2]);
    collect(b.aiNotifId);
    console.log(
      `   media=${b.media.length} labeledAi=${b.labeledAiImages.length} allAi=${b.allImagesAreAi} ` +
        `reject=${b.rejectPost} notifId=${b.aiNotifId} rejected=${b.rejected.length}`,
    );
    check(b.rejectPost === true, 'bài bị HỦY');
    check(b.allImagesAreAi === true, 'allImagesAreAi = true');
    check(b.labeledAiImages.length === 2, 'cả 2 ảnh được nhận diện là AI');
    check(typeof b.aiNotifId === 'number', 'đã tạo thông báo lỗi cho người dùng');

    if (b.aiNotifId) {
      const notif = await prisma.notifications.findUnique({ where: { notif_id: b.aiNotifId } });
      check(notif?.type === 'ai_image_rejected', `thông báo loại = ${notif?.type}`);
      check((notif?.data as any)?.all_images_are_ai === true, 'data.all_images_are_ai = true');
      console.log(`   tiêu đề: ${notif?.title}`);
    }

    // ── C. Toàn bộ ảnh AI (không có khai báo nào) -> vẫn hủy ──
    console.log('\n=== C. Toàn bộ ảnh AI (chỉ phát hiện tự động) ===');
    await resetHashDb();
    const c = await moderatePostImages(userId, [AI_1, AI_2]);
    collect(c.aiNotifId);
    console.log(
      `   media=${c.media.length} labeledAi=${c.labeledAiImages.length} allAi=${c.allImagesAreAi} reject=${c.rejectPost}`,
    );
    check(c.rejectPost === true, 'không thể “lách” bằng cách không khai báo');
    check(c.allImagesAreAi === true, 'allImagesAreAi = true');
    check(
      c.labeledAiImages.every((img) => img.declared === false && img.detected === true),
      'nhãn chỉ đến từ phát hiện tự động (detected=true, declared=false)',
    );

    // ── D. Chỉ ảnh thật ──
    console.log('\n=== D. Chỉ ảnh thật ===');
    await resetHashDb();
    const d = await moderatePostImages(userId, [REAL_1, REAL_2]);
    collect(d.aiNotifId);
    console.log(
      `   media=${d.media.length} labeledAi=${d.labeledAiImages.length} hasAi=${d.hasAiImages} reject=${d.rejectPost}`,
    );
    check(d.rejectPost === false, 'bài được đăng');
    check(d.media.length === 2, 'giữ cả 2 ảnh');
    check(d.labeledAiImages.length === 0, 'không gán nhãn oan ảnh thật');
    check(d.hasAiImages === false, 'has_ai_images = false');
    check(d.aiNotifId === null, 'không tạo thông báo AI');

    // ── E. Ảnh AI đứng đầu danh sách + ảnh thật -> vẫn đăng ──
    console.log('\n=== E. Ảnh AI + ảnh thật (thứ tự ngược) ===');
    await resetHashDb();
    const e = await moderatePostImages(userId, [AI_1, REAL_1]);
    collect(e.aiNotifId);
    console.log(
      `   media=${e.media.length} labeledAi=${e.labeledAiImages.length} hasAi=${e.hasAiImages} reject=${e.rejectPost}`,
    );
    check(e.rejectPost === false, 'bài được đăng');
    check(e.hasAiImages === true, 'có nhãn ảnh AI');
    check(
      e.media.some((m) => m.ai_detected),
      'lưu cờ ai_detected=true cho ảnh AI',
    );
    check(
      e.media.every((m) => m.ai_declared === false),
      'không còn cờ tự khai báo (ai_declared luôn false)',
    );
  } finally {
    server.close();
    if (notifIds.length > 0) {
      await prisma.notifications.deleteMany({ where: { notif_id: { in: notifIds } } });
      console.log(`\nĐã xóa ${notifIds.length} thông báo do test tạo.`);
    }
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
