/**
 * Chẩn đoán độ trễ của LLM: json_schema có thất bại rồi fallback json_object không?
 *
 * Chạy: node --env-file=.env scripts/diagnose-llm-latency.mjs
 */
import { buildJsonSchema } from '../src/search/filter.schema.js';
import { PrismaClient } from '@prisma/client';
import { DISTRICT_DISPLAY } from '../src/search/landmark-map.js';

const prisma = new PrismaClient();
const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';
const MODEL = process.env.LLM_MODEL ?? '';

const wards = await prisma.wards.findMany({ select: { ward_name: true }, orderBy: { ward_id: 'asc' } });
const wardNames = wards.map((w) => w.ward_name);
const districtNames = DISTRICT_DISPLAY.map((d) => d.name);
await prisma.$disconnect();

const schema = buildJsonSchema(wardNames, districtNames);
const schemaJson = JSON.stringify(schema);

console.log(`Model: ${MODEL}`);
console.log(`Schema: ${schemaJson.length} ký tự`);
console.log(`Wards: ${wardNames.length} | Districts: ${districtNames.length}\n`);

const QUERY = 'phòng cho sinh viên dưới 2tr5 gần đại học';

const call = async (label, responseFormat, extra = {}) => {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        messages: [
          { role: 'system', content: 'Trả về JSON đúng schema. Không giải thích.' },
          { role: 'user', content: QUERY },
        ],
        response_format: responseFormat,
        ...extra,
      }),
    });
    const ms = Date.now() - started;
    const text = await res.text();
    const status = res.status;

    let note = '';
    if (!res.ok) {
      try {
        note = JSON.parse(text).error?.message?.replace(/\s+/g, ' ').slice(0, 120) ?? '';
      } catch {
        note = text.replace(/\s+/g, ' ').slice(0, 120);
      }
    } else {
      const j = JSON.parse(text);
      const c = j.choices?.[0]?.message?.content ?? '';
      note = `${c.length} ký tự`;
    }

    console.log(`[${label}] ${status} ${ms}ms ${note}`);
    return { ok: res.ok, ms, status };
  } catch (err) {
    console.log(`[${label}] ERR ${Date.now() - started}ms ${err.message}`);
    return { ok: false, ms: Date.now() - started };
  }
};

console.log('--- A. json_schema (strict) ---');
await call('json_schema', {
  type: 'json_schema',
  json_schema: { name: 'search_filters', strict: true, schema },
});

console.log('\n--- B. json_schema + max_tokens ---');
await call(
  'json_schema+max_tokens',
  { type: 'json_schema', json_schema: { name: 'search_filters', strict: true, schema } },
  { max_tokens: 400 },
);

console.log('\n--- C. json_object ---');
await call('json_object', { type: 'json_object' }, { max_tokens: 400 });

console.log('\n--- D. json_object + reasoning_effort=low ---');
await call('json_object+low', { type: 'json_object' }, { max_tokens: 400, reasoning_effort: 'low' });

console.log('\n--- E. không response_format (đo thuần) ---');
await call('plain', undefined, { max_tokens: 400 });

console.log('\n--- F. json_schema, đo 3 lần liên tiếp ---');
for (let i = 1; i <= 3; i++) {
  await call(
    `json_schema #${i}`,
    { type: 'json_schema', json_schema: { name: 'search_filters', strict: true, schema } },
    { max_tokens: 400 },
  );
}
