/**
 * Benchmark model với ĐÚNG schema + system prompt thật của dự án.
 *
 * Chạy: node --env-file=.env --import tsx scripts/bench-llm-real.ts
 *
 * Mục tiêu: tìm model cho độ trễ chấp nhận được (< 2s) khi phải mang theo
 * schema 126 phường và system prompt đầy đủ.
 */
import { PrismaClient } from '@prisma/client';
import { buildJsonSchema } from '../src/search/filter.schema.js';
import { DISTRICT_DISPLAY } from '../src/search/landmark-map.js';

const prisma = new PrismaClient();
const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';

const wards = await prisma.wards.findMany({ select: { ward_name: true }, orderBy: { ward_id: 'asc' } });
const wardNames = wards.map((w) => w.ward_name);
const districtNames = DISTRICT_DISPLAY.map((d) => d.name);
await prisma.$disconnect();

const schema = buildJsonSchema(wardNames, districtNames);

// Rút gọn system prompt giống bản thật nhưng gọn hơn để đo
const SYSTEM = `Bạn là bộ trích xuất bộ lọc tìm kiếm phòng trọ Hà Nội. Trả JSON theo schema.
"3 triệu"/"3tr"=3000000; "3tr5"/"3 triệu rưỡi"=3500000; "dưới/tối đa"=price_max;
"trên/tối thiểu"=price_min; "khoảng 2-3 triệu"=cả hai; "phòng 3 triệu"=price_max.
"25m2"=area_min. amenities chỉ: has_wifi, has_air_con, has_parking, furnished, has_balcony.
Khái niệm khác (gác xép, nuôi mèo) -> unmatched_terms.
"gần X" (địa danh) -> ward_name=null, ghi vào semantic_query.
ward_name/district_name PHẢI có trong danh sách.
Phường hợp lệ: ${wardNames.join(' | ')}
Quận hợp lệ: ${districtNames.join(' | ')}`;

const QUERY = 'phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo';

const MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
];

const EFFORTS = [undefined, 'none', 'minimal'];

const run = async (model, effort) => {
  const started = Date.now();
  const body = {
    model,
    temperature: 0,
    max_tokens: 400,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: QUERY },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'search_filters', strict: true, schema },
    },
  };
  if (effort) body.reasoning_effort = effort;

  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body),
    });
    const ms = Date.now() - started;
    const text = await res.text();

    if (!res.ok) {
      let note = text;
      try {
        note = JSON.parse(text).error?.message ?? text;
      } catch {
        /* ignore */
      }
      return { model, effort, ok: false, ms, note: `${res.status}: ${String(note).replace(/\s+/g, ' ').slice(0, 70)}` };
    }

    const content = JSON.parse(text).choices?.[0]?.message?.content ?? '';
    const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    let price = null;
    let ok = false;
    try {
      const parsed = JSON.parse(cleaned);
      price = parsed.price_max;
      ok = price === 3_000_000;
    } catch {
      /* ignore */
    }
    return { model, effort, ok, ms, note: `price_max=${price}` };
  } catch (err) {
    return { model, effort, ok: false, ms: Date.now() - started, note: err.message.slice(0, 70) };
  }
};

console.log(`Schema: ${JSON.stringify(schema).length} ký tự | System: ${SYSTEM.length} ký tự\n`);
console.log(`${'MODEL'.padEnd(26)} ${'EFFORT'.padEnd(8)} ${'OK'.padEnd(4)} ${'MS'.padStart(6)}  GHI CHÚ`);
console.log('-'.repeat(100));

const results = [];
for (const model of MODELS) {
  for (const effort of EFFORTS) {
    const r = await run(model, effort);
    results.push(r);
    console.log(
      `${r.model.padEnd(26)} ${String(effort ?? '-').padEnd(8)} ${(r.ok ? 'OK' : 'FAIL').padEnd(4)} ` +
        `${String(r.ms).padStart(6)}  ${r.note}`,
    );
  }
}

console.log('\n' + '='.repeat(100));
const good = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);
if (good.length === 0) {
  console.log('Không cấu hình nào vừa đúng vừa nhanh.');
} else {
  console.log('Nhanh nhất mà vẫn đúng:');
  good.slice(0, 5).forEach((r, i) =>
    console.log(`  ${i + 1}. ${r.model} (effort=${r.effort ?? '-'}) — ${r.ms}ms`),
  );
  const best = good[0];
  console.log(`\n=> Nên đặt LLM_MODEL=${best.model}` + (best.effort ? ` + reasoning_effort=${best.effort}` : ''));
}
