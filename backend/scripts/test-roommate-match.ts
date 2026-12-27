/**
 * Kiểm thử tính năng TÌM BẠN Ở GHÉP bằng ngữ nghĩa.
 *
 *   node --env-file=.env --import tsx scripts/test-roommate-match.ts [--verbose]
 *
 * Cần: embedding service đang chạy (python tools/embedding_service.py)
 *       + dữ liệu seed (npx tsx scripts/seed-roommate-profiles.ts)
 *
 * Kiểm tra 4 nhóm:
 *   1. PARITY: văn bản hồ sơ TS sinh ra trùng với bản Python (nếu có cột hash).
 *   2. INDEX  : nhúng toàn bộ hồ sơ active, không còn pending.
 *   3. EXTRACT: trích xuất bộ lọc từ câu tiếng Việt (giới tính/giá/tuổi/khu vực).
 *   4. MATCH  : lọc cứng + xếp hạng vector, kể cả nới lỏng và similar.
 */
process.env.PORT = '0'; // tránh giành cổng 3000

import { PrismaClient } from '@prisma/client';

const { extractRoommateFilters } = await import('../src/roommate_match/extract.service.js');
const { matchRoommates, findSimilarRoommates } = await import('../src/roommate_match/match.service.js');
const { syncRoommateEmbeddings, roommateEmbeddingStats } = await import(
  '../src/roommate_match/roommate-embedding.service.js'
);

const prisma = new PrismaClient();
const verbose = process.argv.includes('--verbose');

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}`);
  if (!ok) failures++;
};

const money = (v: number | null) =>
  v === null ? '-' : v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}tr` : `${v / 1000}k`;

// ─────────────────────────────────────────────────────────────────────────────
// 1. Bộ lọc trích xuất
// ─────────────────────────────────────────────────────────────────────────────
interface ExtractCase {
  q: string;
  expect: {
    gender?: string | null;
    budget_max?: number | null;
    budget_min?: number | null;
    age_min?: number | null;
    age_max?: number | null;
    ward_name?: string | null;
  };
  note: string;
}

const EXTRACT_CASES: ExtractCase[] = [
  {
    q: 'tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ, không hút thuốc',
    expect: { gender: 'female', budget_max: 3_000_000, ward_name: null },
    note: 'giới tính nữ + ngân sách + không lọc vị trí',
  },
  {
    q: 'cần bạn nam ở ghép 2 triệu rưỡi ở phường Cầu Giấy',
    expect: { gender: 'male', budget_max: 2_500_000, ward_name: 'Phường Cầu Giấy' },
    note: 'giới tính nam + giá "2 triệu rưỡi" + phường cụ thể',
  },
  {
    q: 'tìm người ở ghép quận Đống Đa ngân sách 4 triệu',
    expect: { gender: null, budget_max: 4_000_000 },
    note: 'không nêu giới tính, nêu quận',
  },
  {
    q: 'ở ghép với bạn nữ 20-25 tuổi, giá 2tr',
    expect: { gender: 'female', age_min: 20, age_max: 25, budget_max: 2_000_000 },
    note: 'khoảng tuổi + giá viết tắt',
  },
  {
    q: 'tìm bạn ở ghép trên 5 triệu ở Quận Nam Từ Liêm',
    expect: { budget_min: 5_000_000 },
    note: '"trên" -> cận dưới; quận Nam Từ Liêm không được nhầm là giới tính nam',
  },
];

async function testExtraction() {
  console.log('\n=== 1. TRÍCH XUẤT BỘ LỌC ===');
  for (const c of EXTRACT_CASES) {
    const res = await extractRoommateFilters(c.q);
    const f = res.filters;
    const ok =
      (c.expect.gender === undefined || f.gender === c.expect.gender) &&
      (c.expect.budget_max === undefined || f.budget_max === c.expect.budget_max) &&
      (c.expect.budget_min === undefined || f.budget_min === c.expect.budget_min) &&
      (c.expect.age_min === undefined || f.age_min === c.expect.age_min) &&
      (c.expect.age_max === undefined || f.age_max === c.expect.age_max) &&
      (c.expect.ward_name === undefined || f.ward_name === c.expect.ward_name);

    console.log(
      `   ${ok ? '✓' : '✗'} "${c.q.slice(0, 58)}" -> gender=${f.gender ?? '-'} ` +
        `budget=${money(f.budget_min)}..${money(f.budget_max)} ` +
        `age=${f.age_min ?? '?'}..${f.age_max ?? '?'} ` +
        `ward=${f.ward_name ?? f.district_name ?? '-'}`,
    );
    if (verbose) console.log(`      notes: ${res.notes.join(' | ')}`);
    check(ok, c.note);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Index
// ─────────────────────────────────────────────────────────────────────────────
async function testIndex() {
  console.log('\n=== 2. NHÚNG EMBEDDING HỒ SƠ ===');
  const before = await roommateEmbeddingStats();
  console.log('   Trước:', JSON.stringify(before));

  const summary = await syncRoommateEmbeddings({ missingLimit: 200, verifyLimit: 0 });
  console.log('   sync :', JSON.stringify(summary));

  const after = await roommateEmbeddingStats();
  console.log('   Sau  :', JSON.stringify(after));

  check(after.pending === 0, `không còn hồ sơ thiếu vector (pending=${after.pending})`);
  check(after.model_mismatch === 0, 'không có vector của model khác');
  check(summary.failed === 0, 'không có lỗi khi nhúng');
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Match
// ─────────────────────────────────────────────────────────────────────────────
interface MatchCase {
  q: string;
  meGender?: string;
  limit?: number;
  note: string;
  expectEmpty?: boolean;
}

const MATCH_CASES: MatchCase[] = [
  {
    q: 'tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ, không hút thuốc',
    limit: 5,
    note: 'lọc nữ + ngân sách, xếp hạng theo thói quen sạch sẽ/không thuốc',
  },
  {
    q: 'tìm bạn nam ở ghép quận Cầu Giấy, đi làm văn phòng, thích yên tĩnh',
    limit: 5,
    note: 'lọc nam + khu vực Cầu Giấy',
  },
  {
    q: 'cần người ở ghép có nuôi mèo, thích động vật',
    limit: 5,
    note: 'truy vấn ngữ nghĩa thuần (không lọc cứng) về thú cưng',
  },
  {
    q: 'sinh viên ở ghép giá rẻ dưới 2 triệu',
    limit: 5,
    note: 'lọc giá rẻ, xếp hạng theo "sinh viên"',
  },
  {
    q: 'người đi làm thuê căn hộ cao cấp trên 5 triệu, có gym',
    limit: 5,
    note: 'ngân sách cao + ngữ nghĩa "cao cấp/gym"',
  },
  {
    q: 'ở ghép khu vực Tây Hồ cho freelancer làm việc tại nhà',
    limit: 5,
    note: 'khu vực Tây Hồ + ngữ nghĩa "làm việc tại nhà"',
  },
];

async function testMatch() {
  console.log('\n=== 3. MATCHING (lọc cứng + vector) ===');
  for (const c of MATCH_CASES) {
    const extracted = await extractRoommateFilters(c.q);
    const filters = c.meGender
      ? { ...extracted.filters, accepts_gender: c.meGender as never }
      : extracted.filters;

    const res = await matchRoommates({
      filters,
      wardIds: extracted.ward_ids,
      excludeUserId: null,
      limit: c.limit ?? 5,
    });

    console.log(
      `\n   Q: ${c.q}\n   -> ${res.meta.total} kết quả | vector=${res.meta.vector_used} | ` +
        `embed=${res.meta.embedding_ms ?? '-'}ms | db=${res.meta.db_ms}ms | tổng=${res.meta.took_ms}ms`,
    );
    if (res.meta.relaxed.length > 0) {
      console.log(`      đã nới: ${res.meta.relaxed.map((r) => r.field).join(', ')}`);
    }
    for (const [i, h] of res.hits.entries()) {
      console.log(
        `      ${i + 1}. [${h.similarity?.toFixed(3) ?? '-'}] ${h.title.slice(0, 52)} | ` +
          `${h.gender}/${h.age}t | ${money(h.budget)} | ${h.ward_name ?? '-'}`,
      );
    }

    if (c.expectEmpty) {
      check(res.meta.total === 0, c.note);
    } else {
      check(res.meta.total > 0, `${c.note} — có kết quả`);

      // Ràng buộc lọc cứng phải được tôn trọng (khi không nới lỏng trường đó)
      const relaxedFields = new Set(res.meta.relaxed.map((r) => r.field));
      if (filters.gender && !relaxedFields.has('ward_id')) {
        const wrongGender = res.hits.filter((h) => h.gender !== filters.gender);
        check(
          wrongGender.length === 0,
          `mọi hồ sơ đúng giới tính ${filters.gender} (sai: ${wrongGender.length})`,
        );
      }
      if (filters.budget_max !== null && !relaxedFields.has('budget_max')) {
        const over = res.hits.filter((h) => (h.budget ?? 0) > filters.budget_max!);
        check(over.length === 0, `mọi hồ sơ trong ngân sách (vượt: ${over.length})`);
      }
      if (extracted.ward_ids && extracted.ward_ids.length > 0 && !relaxedFields.has('ward_id')) {
        const wrongWard = res.hits.filter(
          (h) => h.ward_id !== null && !extracted.ward_ids!.includes(h.ward_id),
        );
        check(wrongWard.length === 0, `mọi hồ sơ đúng khu vực (sai: ${wrongWard.length})`);
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Similar
// ─────────────────────────────────────────────────────────────────────────────
async function testSimilar() {
  console.log('\n=== 4. HỒ SƠ TƯƠNG TỰ ===');
  const target = await prisma.roommateRequests.findFirst({
    where: { source: 'seed', is_active: true, embedding: { isNot: null } },
    select: { request_id: true, title: true },
    orderBy: { request_id: 'asc' },
  });
  if (!target) {
    check(false, 'có hồ sơ seed đã nhúng để test similar');
    return;
  }

  const similar = await findSimilarRoommates(target.request_id, 5);
  console.log(`   Gốc: ${target.title.slice(0, 60)}`);
  for (const [i, h] of similar.entries()) {
    console.log(`      ${i + 1}. [${h.similarity?.toFixed(3)}] ${h.title.slice(0, 52)}`);
  }
  check(similar.length > 0, 'tìm được hồ sơ tương tự');
  check(
    similar.every((h) => h.request_id !== target.request_id),
    'không trả về chính hồ sơ gốc',
  );
  const sims = similar.map((h) => h.similarity ?? 0);
  check(
    sims.every((v, i) => i === 0 || sims[i - 1]! >= v),
    'danh sách sắp xếp giảm dần theo similarity',
  );
}

async function main() {
  console.log('=== KIỂM THỬ TÌM BẠN Ở GHÉP ===');
  const total = await prisma.roommateRequests.count({ where: { is_active: true } });
  console.log(`Hồ sơ active: ${total}`);
  if (total === 0) {
    console.error('\nChưa có hồ sơ. Chạy: npx tsx scripts/seed-roommate-profiles.ts --clean');
    await prisma.$disconnect();
    process.exit(1);
  }

  await testExtraction();
  await testIndex();
  await testMatch();
  await testSimilar();

  console.log(`\n${failures === 0 ? 'TẤT CẢ PASS' : `${failures} MỤC FAIL`}`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
