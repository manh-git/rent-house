/**
 * Thử nhanh nhiều model để chọn model phù hợp cho trích xuất bộ lọc.
 *
 * Chạy: node --env-file=.env scripts/bench-llm-models.mjs
 *
 * Tiêu chí: model phải trả JSON đúng schema, và độ trễ càng thấp càng tốt
 * (vì nó nằm trên đường tới hạn của endpoint /search).
 */
const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';

const CANDIDATES = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
];

const PROMPT = `Trích xuất bộ lọc tìm kiếm phòng trọ từ câu sau:
"phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo"

Chỉ trả JSON đúng hình dạng, không giải thích:
{"price_max": number|null, "price_min": number|null, "area_min": number|null,
 "area_max": number|null, "bedrooms": integer|null, "bathrooms": integer|null,
 "ward_name": string|null, "district_name": string|null, "amenities": string[],
 "post_type": string|null, "semantic_query": string|null, "unmatched_terms": string[]}

Quy ước: "3 triệu" = 3000000. amenities chỉ được dùng: has_wifi, has_air_con,
has_parking, furnished, has_balcony. "gác xép", "nuôi mèo" không có cột nên đưa
vào unmatched_terms. "gần Bách Khoa" không phải tên phường nên để ward_name=null
và ghi vào semantic_query.`;

const REQUIRED = [
  'price_max', 'price_min', 'area_min', 'area_max', 'bedrooms', 'bathrooms',
  'ward_name', 'district_name', 'amenities', 'post_type', 'semantic_query', 'unmatched_terms',
];

const tryModel = async (model) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const started = Date.now();

  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [{ role: 'user', content: PROMPT }],
        response_format: { type: 'json_object' },
        max_tokens: 500,
      }),
    });

    const ms = Date.now() - started;
    const text = await res.text();

    if (!res.ok) {
      const msg = (() => {
        try {
          return JSON.parse(text).error?.message ?? text;
        } catch {
          return text;
        }
      })();
      return { model, ok: false, ms, note: `HTTP ${res.status}: ${String(msg).slice(0, 110)}` };
    }

    const content = JSON.parse(text).choices?.[0]?.message?.content ?? '';
    const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return { model, ok: false, ms, note: 'JSON không parse được' };
    }

    const missing = REQUIRED.filter((k) => !(k in parsed));
    const priceOk = parsed.price_max === 3_000_000;
    const amenityOk = Array.isArray(parsed.amenities) &&
      parsed.amenities.every((a) => ['has_wifi', 'has_air_con', 'has_parking', 'furnished', 'has_balcony'].includes(a));

    const ok = missing.length === 0 && priceOk && amenityOk;

    return {
      model,
      ok,
      ms,
      note: [
        missing.length ? `thiếu trường: ${missing.join(',')}` : 'đủ trường',
        priceOk ? 'price_max đúng' : `price_max=${parsed.price_max} (sai)`,
        amenityOk ? 'amenities hợp lệ' : `amenities lạ: ${JSON.stringify(parsed.amenities)}`,
      ].join(' | '),
    };
  } catch (err) {
    return {
      model,
      ok: false,
      ms: Date.now() - started,
      note: err.name === 'AbortError' ? 'timeout 20s' : err.message,
    };
  } finally {
    clearTimeout(timer);
  }
};

console.log(`Endpoint: ${BASE}\n`);
console.log(`${'MODEL'.padEnd(28)} ${'OK'.padEnd(4)} ${'MS'.padStart(6)}  GHI CHÚ`);
console.log('-'.repeat(110));

const results = [];
for (const model of CANDIDATES) {
  const r = await tryModel(model);
  results.push(r);
  console.log(`${r.model.padEnd(28)} ${(r.ok ? 'OK' : 'FAIL').padEnd(4)} ${String(r.ms).padStart(6)}  ${r.note}`);
}

const usable = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);

console.log('\n' + '='.repeat(110));
if (usable.length === 0) {
  console.log('Không model nào dùng được với key hiện tại.');
  process.exit(1);
}

console.log('Xếp hạng model dùng được (nhanh nhất trước):');
usable.forEach((r, i) => console.log(`  ${i + 1}. ${r.model} — ${r.ms}ms`));
console.log(`\n=> Nên đặt LLM_MODEL=${usable[0].model}`);
