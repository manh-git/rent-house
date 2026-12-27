/**
 * Kiểm tra kết nối LLM và khả năng structured output.
 *
 * Chạy:
 *   node --env-file=.env scripts/test-llm-connection.mjs
 *
 * Script kiểm tra theo thứ tự:
 *   1. /chat/completions có phản hồi không (kết nối + auth)
 *   2. response_format=json_schema có được hỗ trợ không
 *   3. response_format=json_object (phương án dự phòng)
 *   4. Độ trễ trung bình
 */

const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';
// Cho phép ghi đè model: node --env-file=.env scripts/test-llm-connection.mjs gemini-3.8-flash
const MODEL = process.argv[2] ?? process.env.LLM_MODEL ?? '';
const TIMEOUT = Number(process.env.LLM_TIMEOUT_MS ?? 15000);

const mask = (s) => (s.length <= 8 ? '***' : `${s.slice(0, 4)}…${s.slice(-4)} (${s.length} chars)`);

console.log('=== CẤU HÌNH ===');
console.log(`base_url : ${BASE || '(trống)'}`);
console.log(`model    : ${MODEL || '(trống)'}`);
console.log(`api_key  : ${KEY ? mask(KEY) : '(trống)'}`);
console.log(`timeout  : ${TIMEOUT}ms`);

if (!BASE || !KEY || !MODEL) {
  console.log('\nTHIẾU cấu hình — kiểm tra LLM_BASE_URL / LLM_API_KEY / LLM_MODEL trong backend/.env');
  process.exit(1);
}

const call = async (label, body) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  const started = Date.now();

  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      signal: controller.signal,
      body: JSON.stringify({ model: MODEL, ...body }),
    });

    const text = await res.text();
    const ms = Date.now() - started;

    if (!res.ok) {
      console.log(`\n[${label}] HTTP ${res.status} (${ms}ms)`);
      console.log(`   ${text.slice(0, 400).replace(/\s+/g, ' ')}`);
      return { ok: false, status: res.status, ms };
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      console.log(`\n[${label}] HTTP 200 nhưng body không phải JSON: ${text.slice(0, 200)}`);
      return { ok: false, status: 200, ms };
    }

    const content = json.choices?.[0]?.message?.content ?? '';
    console.log(`\n[${label}] HTTP 200 (${ms}ms) — nội dung ${content.length} ký tự`);
    console.log(`   ${content.slice(0, 260).replace(/\s+/g, ' ')}`);

    let parsed = null;
    try {
      parsed = JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim());
    } catch {
      /* không parse được */
    }

    if (parsed) console.log(`   JSON hợp lệ ✓ price_max=${parsed.price_max}`);
    else console.log('   JSON KHÔNG parse được ✗');

    return { ok: true, status: 200, ms, parsed };
  } catch (err) {
    const ms = Date.now() - started;
    console.log(`\n[${label}] LỖI sau ${ms}ms: ${err.name === 'AbortError' ? 'timeout' : err.message}`);
    return { ok: false, ms };
  } finally {
    clearTimeout(timer);
  }
};

const PROMPT = 'Trích xuất bộ lọc từ câu: "phòng dưới 3 triệu gần Bách Khoa có gác xép"';

const FILTER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['price_max', 'price_min', 'area_min', 'area_max', 'bedrooms', 'bathrooms',
    'ward_name', 'district_name', 'amenities', 'post_type', 'semantic_query', 'unmatched_terms'],
  properties: {
    price_max: { type: ['number', 'null'] },
    price_min: { type: ['number', 'null'] },
    area_min: { type: ['number', 'null'] },
    area_max: { type: ['number', 'null'] },
    bedrooms: { type: ['integer', 'null'] },
    bathrooms: { type: ['integer', 'null'] },
    ward_name: { type: ['string', 'null'] },
    district_name: { type: ['string', 'null'] },
    amenities: { type: 'array', items: { type: 'string' } },
    post_type: { type: ['string', 'null'] },
    semantic_query: { type: ['string', 'null'] },
    unmatched_terms: { type: 'array', items: { type: 'string' } },
  },
};

const main = async () => {
  // 1) Gọi tối giản — kiểm tra kết nối + auth
  const basic = await call('1. Kết nối cơ bản', {
    messages: [{ role: 'user', content: 'Trả lời đúng một từ: OK' }],
    max_tokens: 10,
  });

  if (!basic.ok) {
    console.log('\n=> KHÔNG kết nối được LLM. Kiểm tra lại base_url / api_key / model.');
    process.exit(1);
  }

  // 2) Structured output đầy đủ
  const strict = await call('2. json_schema (structured output)', {
    messages: [{ role: 'user', content: PROMPT }],
    temperature: 0,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'search_filters', strict: true, schema: FILTER_SCHEMA },
    },
  });

  // 3) Dự phòng json_object
  const jsonMode = await call('3. json_object (dự phòng)', {
    messages: [{ role: 'user', content: `${PROMPT}\n\nChỉ trả JSON, không giải thích.` }],
    temperature: 0,
    response_format: { type: 'json_object' },
  });

  // 4) Đo độ trễ
  console.log('\n=== ĐỘ TRỄ (3 lần) ===');
  const times = [];
  for (let i = 0; i < 3; i++) {
    const r = await call(`   lần ${i + 1}`, {
      messages: [{ role: 'user', content: PROMPT }],
      temperature: 0,
      response_format: { type: 'json_object' },
      max_tokens: 400,
    });
    if (r.ms) times.push(r.ms);
  }
  if (times.length) {
    const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
    console.log(`   trung bình: ${avg}ms | thấp nhất: ${Math.min(...times)}ms | cao nhất: ${Math.max(...times)}ms`);
  }

  console.log('\n=== KẾT LUẬN ===');
  console.log(`Kết nối            : ${basic.ok ? 'OK' : 'THẤT BẠI'}`);
  console.log(`json_schema        : ${strict.ok ? 'OK' : 'KHÔNG hỗ trợ (sẽ tự lùi về json_object)'}`);
  console.log(`json_object        : ${jsonMode.ok ? 'OK' : 'THẤT BẠI'}`);
  console.log(`JSON parse được    : ${strict.parsed || jsonMode.parsed ? 'OK' : 'KHÔNG'}`);

  const usable = jsonMode.ok || strict.ok;
  console.log(`\n=> ${usable ? 'LLM DÙNG ĐƯỢC' : 'LLM CHƯA DÙNG ĐƯỢC'}`);
  process.exit(usable ? 0 : 1);
};

main();
