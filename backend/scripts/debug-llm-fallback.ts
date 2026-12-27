/**
 * Kiểm tra lý do LLM fallback về rule-based cho một số câu hỏi.
 *
 * Chạy: node --env-file=.env --import tsx scripts/debug-llm-fallback.ts
 */
import { extractFilters, __clearExtractionCache } from '../src/search/filters.service.js';
import { isLlmConfigured } from '../src/search/llm-filter.service.js';

const QUERIES = [
  'phòng full nội thất có chỗ để xe',
  'phòng cho sinh viên gần đại học Bách Khoa dưới 2tr5',
  'studio 30m2 ở Tây Hồ',
  'phòng trọ gần Keangnam',
];

const main = async () => {
  console.log(`LLM configured: ${isLlmConfigured()}`);
  console.log(`Model: ${process.env.LLM_MODEL}\n`);

  for (const q of QUERIES) {
    __clearExtractionCache();
    const started = Date.now();
    const r = await extractFilters(q);

    console.log(`Q: ${q}`);
    console.log(`   source=${r.source} | ${Date.now() - started}ms | took_ms=${r.took_ms}`);
    for (const n of r.notes) console.log(`   note: ${n}`);
    console.log(`   price_max=${r.filters.price_max} | area=${r.filters.area_min}..${r.filters.area_max}`);
    console.log();
  }
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
