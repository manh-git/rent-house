/**
 * Kiểm chứng 2 bộ câu hỏi CSV (mỗi bộ 100 câu) khớp với bộ trích xuất bộ lọc.
 *
 *   node --env-file=.env --import tsx scripts/check-qa-datasets.ts
 *   node --env-file=.env --import tsx scripts/check-qa-datasets.ts --verbose
 *   node --env-file=.env --import tsx scripts/check-qa-datasets.ts --only=room
 *   node --env-file=.env --import tsx scripts/check-qa-datasets.ts --only=roommate
 *
 * Với mỗi dòng CSV, script chạy đúng đường trích xuất mà API dùng
 * (KHÔNG gọi LLM để kết quả tất định) rồi so với nhãn trong file.
 *
 * Mục đích: bộ CSV vừa là tài liệu, vừa là regression test cho bộ trích xuất.
 * Nếu sửa parser mà làm sai các ca này -> script báo FAIL ngay.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { extractFiltersByRules } from '../src/search/vn-extract.util.js';
import { normalizeText } from '../src/search/vn-extract.util.js';
import { findLandmarkMatches } from '../src/search/landmark-map.js';
import { resolveLocation } from '../src/search/ward-lookup.js';
import { extractRoommateFilters } from '../src/roommate_match/extract.service.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const ROOM_CSV = path.join(PROJECT_ROOT, 'data', 'qa_tim_phong_tro.csv');
const ROOMMATE_CSV = path.join(PROJECT_ROOT, 'data', 'qa_tim_ban_o_ghep.csv');

// ─────────────────────────────────────────────────────────────────────────────
// Parser CSV tối giản (RFC 4180: ngoặc kép + xuống dòng trong ô)
// ─────────────────────────────────────────────────────────────────────────────
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

type Rec = Record<string, string>;

function toRecords(filePath: string): Rec[] {
  const table = parseCsv(readFileSync(filePath, 'utf-8'));
  if (table.length < 2) return [];
  const header = (table[0] ?? []).map((h) => h.trim());
  return table.slice(1).map((cells) => {
    const obj: Rec = {};
    header.forEach((key, idx) => {
      obj[key] = (cells[idx] ?? '').trim();
    });
    return obj;
  });
}

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const str = (v: string | undefined): string | null => (v ? v : null);

const list = (v: string | undefined): string[] =>
  (v ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .sort();

const sameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const money = (v: number | null) =>
  v === null ? '-' : v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}tr` : `${v / 1000}k`;

// ─────────────────────────────────────────────────────────────────────────────
// So khớp
// ─────────────────────────────────────────────────────────────────────────────
interface Mismatch {
  field: string;
  expected: string;
  actual: string;
}

const cmpNum = (fails: Mismatch[], field: string, expected: number | null, actual: number | null) => {
  if (expected !== actual) {
    fails.push({ field, expected: String(expected), actual: String(actual) });
  }
};

/** Nhãn của cột `variant` để in ra log (có dấu / không dấu). */
type Variant = 'query' | 'query_no_diacritics';
const VARIANTS: Array<{ field: Variant; label: string }> = [
  { field: 'query', label: 'có dấu' },
  { field: 'query_no_diacritics', label: 'không dấu' },
];

/**
 * Đếm số ca thực sự chạy: ô biến thể để trống nghĩa là câu đó MƠ HỒ khi bỏ dấu
 * (vd "sinh viên năm 3" -> "sinh vien nam 3") nên CSV chủ động bỏ trống.
 */
const countCases = (rows: Rec[]): number =>
  rows.reduce(
    (sum, r) => sum + VARIANTS.filter(({ field }) => (r[field] ?? '') !== '').length,
    0,
  );

// ─────────────────────────────────────────────────────────────────────────────
// Bộ 1: tìm phòng trọ
// ─────────────────────────────────────────────────────────────────────────────
interface CaseFailure {
  id: string;
  variant: string;
  q: string;
  fails: Mismatch[];
}

async function checkRoom(verbose: boolean) {
  const rows = toRecords(ROOM_CSV);
  const total = countCases(rows);
  console.log(`\n=== BỘ 1: TÌM PHÒNG TRỌ (${rows.length} câu -> ${total} ca) ===`);

  let pass = 0;
  const failures: CaseFailure[] = [];

  for (const r of rows) {
    for (const { field, label } of VARIANTS) {
      const q = r[field] ?? '';
      if (!q) continue;

      // Đúng đường chạy thật: landmark trước (che câu), rules trên câu GỐC,
      // rồi resolve vị trí trên câu ĐÃ CHE để địa danh không thành lọc cứng.
      const normalized = normalizeText(q);
      const { hints, maskedQuery } = findLandmarkMatches(normalized);
      const filters = extractFiltersByRules(q, hints);
      const location = await resolveLocation(maskedQuery);

      const fails: Mismatch[] = [];

      cmpNum(fails, 'price_min', num(r['expect_price_min']), filters.price_min);
      cmpNum(fails, 'price_max', num(r['expect_price_max']), filters.price_max);
      cmpNum(fails, 'area_min', num(r['expect_area_min']), filters.area_min);
      cmpNum(fails, 'area_max', num(r['expect_area_max']), filters.area_max);
      cmpNum(fails, 'bedrooms', num(r['expect_bedrooms']), filters.bedrooms);
      cmpNum(fails, 'bathrooms', num(r['expect_bathrooms']), filters.bathrooms);

      const expAmen = list(r['expect_amenities']);
      const actAmen = [...filters.amenities].sort();
      if (!sameSet(expAmen, actAmen)) {
        fails.push({
          field: 'amenities',
          expected: expAmen.join('+') || '-',
          actual: actAmen.join('+') || '-',
        });
      }

      const expWard = str(r['expect_ward']);
      if (expWard !== location.ward_name) {
        fails.push({ field: 'ward_name', expected: expWard ?? '-', actual: location.ward_name ?? '-' });
      }

      const expDistrict = str(r['expect_district']);
      if (expDistrict !== location.district_name) {
        fails.push({
          field: 'district_name',
          expected: expDistrict ?? '-',
          actual: location.district_name ?? '-',
        });
      }

      const expHint = str(r['expect_hint_ward']);
      if (expHint !== null) {
        const got = hints[0]?.ward_name ?? null;
        if (got !== expHint) {
          fails.push({ field: 'hint_ward', expected: expHint, actual: got ?? '-' });
        }
      }

      if (fails.length === 0) pass++;
      else failures.push({ id: r['id'] ?? '?', variant: label, q, fails });

      if (verbose) {
        const mark = fails.length === 0 ? '✓' : '✗';
        console.log(
          `   ${mark} [${r['id']}/${label}] ${q.slice(0, 40)} -> ` +
            `giá ${money(filters.price_min)}..${money(filters.price_max)} | ` +
            `dt ${filters.area_min ?? '-'}..${filters.area_max ?? '-'} | ` +
            `pn=${filters.bedrooms ?? '-'} wc=${filters.bathrooms ?? '-'} | ` +
            `ward=${location.ward_name ?? location.district_name ?? '-'}`,
        );
      }
    }
  }

  if (failures.length > 0) {
    console.log(`\n   ${failures.length} ca lệch nhãn:`);
    for (const f of failures) {
      console.log(`   [${f.id}] ${f.q}`);
      for (const d of f.fails) {
        console.log(`        ${d.field}: mong "${d.expected}" nhận "${d.actual}"`);
      }
    }
  }

  console.log(`   Kết quả: ${pass}/${total} PASS`);
  return pass === total;
}

// ─────────────────────────────────────────────────────────────────────────────
// Bộ 2: tìm bạn ở ghép
// ─────────────────────────────────────────────────────────────────────────────
async function checkRoommate(verbose: boolean) {
  const rows = toRecords(ROOMMATE_CSV);
  const total = countCases(rows);
  console.log(`\n=== BỘ 2: TÌM BẠN Ở GHÉP (${rows.length} câu -> ${total} ca) ===`);

  let pass = 0;
  const failures: CaseFailure[] = [];

  for (const r of rows) {
    for (const { field, label } of VARIANTS) {
      const q = r[field] ?? '';
      if (!q) continue;

      const res = await extractRoommateFilters(q);
      const f = res.filters;

      const fails: Mismatch[] = [];

      const expGender = str(r['expect_gender']);
      if (expGender !== f.gender) {
        fails.push({ field: 'gender', expected: expGender ?? '-', actual: f.gender ?? '-' });
      }

      const expAccepts = str(r['expect_accepts_gender']);
      if (expAccepts !== f.accepts_gender) {
        fails.push({
          field: 'accepts_gender',
          expected: expAccepts ?? '-',
          actual: f.accepts_gender ?? '-',
        });
      }

      cmpNum(fails, 'budget_min', num(r['expect_budget_min']), f.budget_min);
      cmpNum(fails, 'budget_max', num(r['expect_budget_max']), f.budget_max);
      cmpNum(fails, 'age_min', num(r['expect_age_min']), f.age_min);
      cmpNum(fails, 'age_max', num(r['expect_age_max']), f.age_max);

      const expWard = str(r['expect_ward']);
      if (expWard !== f.ward_name) {
        fails.push({ field: 'ward_name', expected: expWard ?? '-', actual: f.ward_name ?? '-' });
      }

      const expDistrict = str(r['expect_district']);
      if (expDistrict !== f.district_name) {
        fails.push({
          field: 'district_name',
          expected: expDistrict ?? '-',
          actual: f.district_name ?? '-',
        });
      }

      // 'ở ghép' xuất hiện ở gần như mọi câu nên không tính vào nhãn lối sống
      const expLifestyle = list(r['expect_lifestyle']);
      const actLifestyle = [...f.unmatched_terms]
        .filter((t) => t !== 'ở ghép')
        .sort();
    if (!sameSet(expLifestyle, actLifestyle)) {
        fails.push({
          field: 'lifestyle',
          expected: expLifestyle.join('+') || '-',
          actual: actLifestyle.join('+') || '-',
        });
      }

      if (fails.length === 0) pass++;
      else failures.push({ id: r['id'] ?? '?', variant: label, q, fails });

      if (verbose) {
        const mark = fails.length === 0 ? '✓' : '✗';
        console.log(
          `   ${mark} [${r['id']}/${label}] ${q.slice(0, 38)} -> ` +
            `gender=${f.gender ?? '-'} accepts=${f.accepts_gender ?? '-'} | ` +
            `giá ${money(f.budget_min)}..${money(f.budget_max)} | ` +
            `tuổi ${f.age_min ?? '?'}..${f.age_max ?? '?'} | ` +
            `vị trí=${f.ward_name ?? f.district_name ?? '-'}`,
        );
      }
    }
  }

  if (failures.length > 0) {
    console.log(`\n   ${failures.length} ca lệch nhãn:`);
    for (const f of failures) {
      console.log(`   [${f.id}] (${f.variant}) ${f.q}`);
      for (const d of f.fails) {
        console.log(`        ${d.field}: mong "${d.expected}" nhận "${d.actual}"`);
      }
    }
  }

  console.log(`   Kết quả: ${pass}/${total} PASS`);
  return pass === total;
}

// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  const verbose = process.argv.includes('--verbose');
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.split('=')[1] : null;

  let ok = true;
  if (!only || only === 'room') ok = (await checkRoom(verbose)) && ok;
  if (!only || only === 'roommate') ok = (await checkRoommate(verbose)) && ok;

  console.log(`\n${ok ? 'TẤT CẢ KHỚP NHÃN' : 'CÓ CA LỆCH NHÃN — xem chi tiết ở trên'}`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
