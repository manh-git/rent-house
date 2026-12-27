/**
 * Kiểm tra nhánh dự phòng: LLM được cấu hình nhưng endpoint lỗi/timeout.
 * Kỳ vọng: vẫn trả bộ lọc rule-based, không ném lỗi.
 *
 * Chạy:
 *   npx tsx scripts/test-llm-fallback.ts
 */
process.env.LLM_BASE_URL = process.env.LLM_BASE_URL ?? 'http://127.0.0.1:9/v1';
process.env.LLM_API_KEY = process.env.LLM_API_KEY ?? 'test-key';
process.env.LLM_MODEL = process.env.LLM_MODEL ?? 'test-model';
process.env.LLM_TIMEOUT_MS = process.env.LLM_TIMEOUT_MS ?? '2500';

const { extractFilters } = await import('../src/search/filters.service.js');
const { validateRawFilters } = await import('../src/search/llm-filter.service.js');
const { normalizeFilters } = await import('../src/search/filter.schema.js');

const main = async () => {
  console.log('=== 1. LLM lỗi -> phải fallback rule-based ===');
  const r = await extractFilters('phòng dưới 3 triệu gần Bách Khoa có gác xép');
  console.log('source      :', r.source);
  console.log('price_max   :', r.filters.price_max);
  console.log('hints       :', r.landmark_hints.map((h) => h.ward_name).join(', ') || '(không có)');
  console.log('notes       :', r.notes.join(' | '));

  const okFallback =
    r.source === 'rules' &&
    r.filters.price_max === 3_000_000 &&
    r.notes.some((n) => n.includes('LLM lỗi'));
  console.log(okFallback ? 'PASS: đã fallback đúng' : 'FAIL: fallback sai');

  console.log('\n=== 2. zod phải từ chối JSON bẩn từ LLM ===');
  const badPayloads: Array<{ label: string; value: unknown }> = [
    { label: 'thiếu hết trường', value: { price_max: 3000000 } },
    { label: 'amenity bịa', value: { ...validShape(), amenities: ['has_swimming_pool'] } },
    { label: 'giá là chữ', value: { ...validShape(), price_max: 'ba triệu' } },
    { label: 'không phải object', value: 'hello' },
  ];

  let zodOk = 0;
  for (const p of badPayloads) {
    const res = validateRawFilters(p.value);
    // Chạy đúng pipeline thật: zod parse -> normalizeFilters (lọc whitelist, kẹp số)
    const normalized = res.success ? normalizeFilters(res.data, 'q') : null;
    const rejectedOrEmpty =
      normalized === null ||
      normalized.price_max === null ||
      normalized.amenities.length === 0;
    if (rejectedOrEmpty) zodOk += 1;
    console.log(`  ${rejectedOrEmpty ? 'OK  ' : 'LOI '} ${p.label}`);
  }
  console.log(`  ${zodOk}/${badPayloads.length} payload bẩn bị chặn/lọc`);

  process.exit(okFallback && zodOk === badPayloads.length ? 0 : 1);
};

function validShape() {
  return {
    price_max: 3000000,
    price_min: null,
    area_min: null,
    area_max: null,
    bedrooms: null,
    bathrooms: null,
    ward_name: null,
    district_name: null,
    amenities: [] as string[],
    post_type: null,
    semantic_query: null,
    unmatched_terms: [] as string[],
  };
}

main().catch((err) => {
  console.error('Lỗi:', err);
  process.exit(1);
});
