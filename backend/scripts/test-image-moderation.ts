/**
 * Script kiểm thử tiện ích kiểm duyệt ảnh (image_validation.util).
 *
 * Cách dùng:
 *   npx tsx backend/scripts/test-image-moderation.ts <url1> <url2> ...
 *
 * Ví dụ (với static server tạm):
 *   npx tsx backend/scripts/test-image-moderation.ts \
 *     http://127.0.0.1:8899/data/image/12.jpg \
 *     http://127.0.0.1:8899/data/image_blurred/12_blur31.jpg
 */
import { validateImageUrls } from '../src/utils/image_validation.util.js';

// CLI tối giản: chỉ nhận danh sách URL ảnh.
// Cờ tự khai báo AI đã bị bỏ — nhãn AI do hệ thống tự phát hiện.
const urls = process.argv.slice(2).filter((a) => !a.startsWith('--'));

if (urls.length === 0) {
  console.error('Cần truyền ít nhất 1 URL ảnh.');
  process.exit(1);
}

const started = Date.now();
const results = await validateImageUrls(urls);

console.log('\n================ KẾT QUẢ KIỂM DUYỆT ẢNH ================');
for (const r of results) {
  const name = r.url.split('/').pop() ?? r.url;
  const status = r.valid ? '✅ HỢP LỆ  ' : '❌ KHÔNG ĐẠT';
  console.log(`\n${status}  ${name}`);
  if (r.reasons.length > 0) {
    for (const reason of r.reasons) console.log(`     - ${reason}`);
  }

  const ai = r.ai;
  const aiLabel = ai.is_ai ? '🤖 ẢNH AI' : '🖼️ Ảnh thường';
  console.log(`     ${aiLabel} | khai báo: ${ai.declared} | phát hiện: ${ai.detected} | tin cậy: ${ai.confidence}`);
  if (ai.generator) console.log(`     Công cụ: ${ai.generator}`);
  if (ai.undeclared_ai) console.log('     ⚠️  Phát hiện AI nhưng người đăng KHÔNG khai báo');
  for (const signal of ai.signals) console.log(`     • ${signal}`);

  if (r.error) console.log(`     (lỗi bộ kiểm tra: ${r.error})`);
}
console.log(`\n⏱️  Thời gian: ${Date.now() - started} ms cho ${urls.length} ảnh`);

const validCount = results.filter((r) => r.valid).length;
const aiCount = results.filter((r) => r.ai.is_ai).length;
console.log(`📊 Tổng: ${results.length} | Hợp lệ: ${validCount} | Không đạt: ${results.length - validCount} | Ảnh AI: ${aiCount}`);
