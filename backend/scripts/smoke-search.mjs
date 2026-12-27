/**
 * Smoke test nhanh cho endpoint /search sau khi làm giàu dữ liệu.
 *
 * Chạy: node scripts/smoke-search.mjs
 */
const BASE = process.env.SEARCH_BASE ?? 'http://127.0.0.1:3000';

const QUERIES = [
  'phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo',
  'phòng 2 triệu rưỡi có wifi ở quận Cầu Giấy',
  'phòng 3tr5 có ban công gần Hồ Tây',
  'phòng 25m2 full nội thất phường Bạch Mai',
  'phòng cho sinh viên dưới 2tr5 gần đại học',
  'studio 30m2 ở Tây Hồ',
];

const money = (v) => (v == null ? '-' : v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}tr` : `${v / 1000}k`);

let failed = 0;

for (const q of QUERIES) {
  const url = `${BASE}/search?q=${encodeURIComponent(q)}&limit=3`;
  try {
    const res = await fetch(url);
    const j = await res.json();

    if (res.status !== 200) {
      console.log(`FAIL ${res.status} — ${q}`);
      failed++;
      continue;
    }

    const f = j.filters;
    console.log(`\nQ: ${q}`);
    console.log(
      `   ${j.meta.total} kết quả | vector=${j.meta.vector_used} | ${j.meta.took_ms}ms | ` +
        `giá ${money(f.price_min)}..${money(f.price_max)} | ward=${f.ward_name ?? '-'} | quận=${f.district_name ?? '-'}`,
    );
    if (f.unmatched_terms.length) console.log(`   không có cột: ${f.unmatched_terms.join(', ')}`);
    if (j.extraction.landmark_hints.length)
      console.log(`   gợi ý: ${j.extraction.landmark_hints.map((h) => h.ward_name).join(' / ')}`);
    if (j.meta.relaxed.length) console.log(`   đã nới: ${j.meta.relaxed.map((r) => r.field).join(', ')}`);

    for (const hit of j.data) {
      console.log(
        `     - ${money(hit.price).padStart(6)} | ${(hit.ward_name ?? '-').padEnd(22)} | ` +
          `sim=${String(hit.similarity).padEnd(7)} | ${(hit.title ?? '').slice(0, 48)}`,
      );
    }

    if (j.data.length === 0) {
      console.log('   (rỗng)');
      failed++;
    }
  } catch (err) {
    console.log(`ERROR — ${q}: ${err.message}`);
    failed++;
  }
}

console.log(`\n${failed === 0 ? 'PASS' : `FAIL (${failed})`} — ${QUERIES.length} câu hỏi`);
process.exit(failed === 0 ? 0 : 1);
