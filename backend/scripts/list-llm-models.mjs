/**
 * Liệt kê các model khả dụng trên endpoint OpenAI-compatible.
 *
 * Chạy: node --env-file=.env scripts/list-llm-models.mjs
 */
const BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LLM_API_KEY ?? '';

if (!BASE || !KEY) {
  console.log('Thiếu LLM_BASE_URL hoặc LLM_API_KEY trong .env');
  process.exit(1);
}

const res = await fetch(`${BASE}/models`, {
  headers: { Authorization: `Bearer ${KEY}` },
});

const text = await res.text();

if (!res.ok) {
  console.log(`HTTP ${res.status}`);
  console.log(text.slice(0, 800));
  process.exit(1);
}

const data = JSON.parse(text);
const models = (data.data ?? []).map((m) => m.id).sort();

console.log(`Tổng: ${models.length} model\n`);

// Nhóm theo họ để dễ đọc
const groups = new Map();
for (const id of models) {
  const family = id.replace(/^models\//, '').split('-').slice(0, 2).join('-');
  if (!groups.has(family)) groups.set(family, []);
  groups.get(family).push(id.replace(/^models\//, ''));
}

for (const [family, ids] of [...groups.entries()].sort()) {
  console.log(`${family}:`);
  for (const id of ids) console.log(`   ${id}`);
}
