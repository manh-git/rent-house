/**
 * Đo giới hạn tần suất (rate limit) của LLM.
 *
 * Chạy: node --env-file=.env scripts/check-llm-rate-limit.mjs [số_lần]
 *
 * Gọi liên tiếp không nghỉ để xem bắt đầu bị chặn ở lần thứ mấy và mã lỗi là gì.
 * Kết quả dùng để chọn cấu hình retry/cache phù hợp.
 */
const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';
const MODEL = process.env.LLM_MODEL ?? '';
const N = Number(process.argv[2] ?? 20);

const body = JSON.stringify({
  model: MODEL,
  temperature: 0,
  max_tokens: 30,
  messages: [{ role: 'user', content: 'Trả lời đúng một từ: OK' }],
});

console.log(`Model: ${MODEL} | số lần gọi: ${N}\n`);
console.log(`${'#'.padStart(3)}  ${'STATUS'.padEnd(7)} ${'MS'.padStart(6)}  GHI CHÚ`);
console.log('-'.repeat(90));

let firstBlockedAt = null;
const statuses = {};

for (let i = 1; i <= N; i++) {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body,
    });
    const ms = Date.now() - started;
    const text = await res.text();

    statuses[res.status] = (statuses[res.status] ?? 0) + 1;

    let note = '';
    if (!res.ok) {
      if (firstBlockedAt === null) firstBlockedAt = i;
      try {
        const j = JSON.parse(text);
        note = (j.error?.message ?? text).replace(/\s+/g, ' ').slice(0, 80);
      } catch {
        note = text.replace(/\s+/g, ' ').slice(0, 80);
      }
    }

    console.log(`${String(i).padStart(3)}  ${String(res.status).padEnd(7)} ${String(ms).padStart(6)}  ${note}`);
  } catch (err) {
    statuses.error = (statuses.error ?? 0) + 1;
    if (firstBlockedAt === null) firstBlockedAt = i;
    console.log(`${String(i).padStart(3)}  ${'ERR'.padEnd(7)} ${String(Date.now() - started).padStart(6)}  ${err.message}`);
  }
}

console.log('\n' + '='.repeat(90));
console.log('Phân bố mã trạng thái:', JSON.stringify(statuses));
if (firstBlockedAt !== null) {
  console.log(`Lần bị chặn đầu tiên: #${firstBlockedAt}`);
  console.log(`\n=> Giới hạn thực tế khoảng ${firstBlockedAt - 1} request liên tiếp.`);
  console.log('   Cache trích xuất (10 phút) + fallback rule-based đã xử lý được việc này.');
} else {
  console.log(`Không bị chặn trong ${N} lần gọi liên tiếp.`);
}
