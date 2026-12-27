/**
 * Test bộ trích xuất bộ lọc + tìm kiếm hybrid trên các câu hỏi tiếng Việt mẫu.
 *
 * Chạy:
 *   cd backend
 *   npx tsx scripts/test-search.ts                # chỉ kiểm tra trích xuất
 *   npx tsx scripts/test-search.ts --with-search  # + chạy tìm kiếm thật
 *   npx tsx scripts/test-search.ts --verbose
 *
 * Script tự kiểm tra:
 *   - JSON sau khi parse zod có đúng schema không
 *   - Có bịa ward_name không (phải nằm trong bảng Wards)
 *   - Số tiền/diện tích có đọc đúng không (so với kỳ vọng)
 */
import { PrismaClient } from '@prisma/client';
import { extractFilters } from '../src/search/filters.service.js';
import { hybridSearch } from '../src/search/hybrid-search.service.js';
import { isLlmConfigured, validateRawFilters } from '../src/search/llm-filter.service.js';
import {
  FEMALE_ONLY_PATTERNS,
  MALE_ONLY_PATTERNS,
  normalizeText,
} from '../src/search/vn-extract.util.js';
import type { AmenityKey, ExtractionResult, SearchFilters } from '../src/search/types.js';
import { GEO_CASES } from './geo-cases.js';

const prisma = new PrismaClient();

interface Expect {
  price_max?: number | null;
  price_min?: number | null;
  area_min?: number | null;
  area_max?: number | null;
  bedrooms?: number | null;
  gender?: 'male' | 'female' | null;
  amenities?: AmenityKey[];
  ward_name?: string | null;
  district_name?: string | null;
  /** Chế độ vị trí mong đợi (bộ 15 câu geo). */
  geo_mode?: 'radius' | 'ward' | 'none';
  radius_km?: number | null;
  radius_source?: 'explicit' | 'default' | null;
  center_includes?: string | null;
  unmatched?: boolean;
}

interface TestCase {
  q: string;
  expect: Expect;
  note?: string;
  /** Chạy thuần rule-based (dùng cho bộ geo để kết quả tất định). */
  ruleOnly?: boolean;
}

const CASES: TestCase[] = [
  {
    q: 'phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo',
    expect: { price_max: 3_000_000, price_min: null },
    note: 'gác xép + nuôi mèo không có cột -> unmatched',
  },
  { q: 'phòng trọ 2 triệu rưỡi', expect: { price_max: 2_500_000 } },
  { q: 'phòng 3tr5 có wifi', expect: { price_max: 3_500_000, amenities: ['has_wifi'] } },
  { q: 'phòng từ 2 đến 3 triệu', expect: { price_min: 2_000_000, price_max: 3_000_000 } },
  {
    q: 'phòng khoảng 2-3 triệu ở quận Cầu Giấy',
    expect: { price_min: 2_000_000, price_max: 3_000_000, district_name: 'Cầu Giấy' },
  },
  { q: 'phòng dưới 3 triệu rưỡi', expect: { price_max: 3_500_000 } },
  { q: 'phòng 2.500.000đ', expect: { price_max: 2_500_000 } },
  { q: 'phòng 300k', expect: { price_max: 300_000 } },
  {
    q: 'phòng trên 2 triệu có điều hoà',
    expect: { price_min: 2_000_000, amenities: ['has_air_con'] },
  },
  { q: 'phòng 25m2 có ban công', expect: { area_min: 25, amenities: ['has_balcony'] } },
  { q: 'phòng 20-30m2', expect: { area_min: 20, area_max: 30 } },
  // ── Khoảng giá / khoảng diện tích (chạy rule-based để không phụ thuộc LLM) ──
  {
    q: 'phòng từ 5 triệu đến 10 triệu',
    ruleOnly: true,
    expect: { price_min: 5_000_000, price_max: 10_000_000 },
    note: 'đơn vị ở CẢ HAI bên',
  },
  {
    q: 'phòng từ 5tr đến 10tr',
    ruleOnly: true,
    expect: { price_min: 5_000_000, price_max: 10_000_000 },
  },
  {
    q: 'phòng 5 triệu đến 10 triệu',
    ruleOnly: true,
    expect: { price_min: 5_000_000, price_max: 10_000_000 },
    note: 'không có chữ "từ"',
  },
  {
    q: 'phòng từ 5 đến 10 triệu',
    ruleOnly: true,
    expect: { price_min: 5_000_000, price_max: 10_000_000 },
    note: 'đơn vị ở bên phải',
  },
  {
    q: 'phòng từ 500k đến 1 triệu',
    ruleOnly: true,
    expect: { price_min: 500_000, price_max: 1_000_000 },
    note: 'đơn vị khác nhau hai bên',
  },
  {
    q: 'phòng có diện tích từ 10m2 đến 30m2',
    ruleOnly: true,
    expect: { area_min: 10, area_max: 30 },
  },
  {
    q: 'phòng diện tích từ 10 đến 30 m2',
    ruleOnly: true,
    expect: { area_min: 10, area_max: 30 },
    note: 'đơn vị chỉ ở bên phải',
  },
  {
    q: 'phòng từ 20m2 đến 30m2 dưới 5 triệu',
    ruleOnly: true,
    expect: { area_min: 20, area_max: 30, price_max: 5_000_000 },
  },
  {
    q: 'phòng 2 phòng ngủ gần Hồ Gươm',
    expect: { bedrooms: 2 },
    note: 'landmark Hồ Gươm -> Phường Hoàn Kiếm',
  },
  { q: 'phòng trọ phường Bạch Mai giá rẻ', expect: { ward_name: 'Phường Bạch Mai' } },
  {
    q: 'phòng quận Hai Bà Trưng dưới 4 triệu',
    expect: { district_name: 'Hai Bà Trưng', price_max: 4_000_000 },
  },
  {
    q: 'phòng full nội thất có chỗ để xe',
    expect: { amenities: ['has_parking', 'furnished'] },
  },
  {
    q: 'phòng trọ gần Keangnam',
    expect: {},
    note: 'landmark Keangnam -> Phường Từ Liêm (chỉ hint, không lọc cứng)',
  },
  {
    q: 'phòng cho sinh viên gần đại học Bách Khoa dưới 2tr5',
    expect: { price_max: 2_500_000 },
  },
  { q: 'studio 30m2 ở Tây Hồ', expect: { area_min: 30, ward_name: 'Phường Tây Hồ' } },

  // ── Giới tính người thuê (rule-based để tất định) ──
  {
    q: 'phòng cho nam trong khoảng giá 5 triệu gần hồ tây',
    ruleOnly: true,
    expect: { gender: 'male', price_max: 5_000_000, geo_mode: 'radius' },
    note: 'không được trả tin "ưu tiên nữ thuê"',
  },
  {
    q: 'phòng cho nữ gần Bách Khoa dưới 3 triệu',
    ruleOnly: true,
    expect: { gender: 'female', price_max: 3_000_000 },
  },
  {
    q: 'phòng ưu tiên nữ ở Cầu Giấy',
    ruleOnly: true,
    expect: { gender: 'female' },
  },
  {
    q: 'phòng cho nam giới ở ghép quận Thanh Xuân',
    ruleOnly: true,
    expect: { gender: 'male' },
  },
  {
    q: 'phòng nam nữ đều được dưới 4 triệu',
    ruleOnly: true,
    expect: { gender: null, price_max: 4_000_000 },
    note: 'nói rõ cả hai giới -> không lọc',
  },
  {
    q: 'phòng không giới hạn giới tính gần Hồ Gươm',
    ruleOnly: true,
    expect: { gender: null },
  },
  {
    q: 'phòng gần hồ tây dưới 5 triệu',
    ruleOnly: true,
    expect: { gender: null },
    note: 'không nhắc giới tính -> không lọc',
  },
];

/**
 * 15 câu gắn nhãn GEO (dùng chung với scripts/test-geo-search.ts).
 * Chạy rule-based để kết quả tất định.
 */
for (const geoCase of GEO_CASES) {
  CASES.push({
    q: geoCase.q,
    ruleOnly: true,
    expect: {
      price_max: geoCase.price_max,
      area_min: geoCase.area_min,
      amenities: geoCase.amenities,
      ward_name: geoCase.ward_name,
      geo_mode: geoCase.mode,
      radius_km: geoCase.radius_km,
      radius_source: geoCase.radius_source,
      center_includes: geoCase.center_includes,
      unmatched: geoCase.unmatched,
    },
    note: geoCase.note,
  });
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const money = (v: number | null) =>
  v === null ? 'null' : v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}tr` : `${v / 1000}k`;

const checkCase = (filters: SearchFilters, expect: Expect, extraction?: ExtractionResult): string[] => {
  const fails: string[] = [];

  const cmp = (label: string, actual: unknown, wanted: unknown) => {
    if (wanted === undefined) return;
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
      fails.push(`${label}: mong ${JSON.stringify(wanted)} nhận ${JSON.stringify(actual)}`);
    }
  };

  cmp('price_max', filters.price_max, expect.price_max);
  cmp('price_min', filters.price_min, expect.price_min);
  cmp('area_min', filters.area_min, expect.area_min);
  cmp('area_max', filters.area_max, expect.area_max);
  cmp('bedrooms', filters.bedrooms, expect.bedrooms);
  cmp('gender', filters.gender, expect.gender);
  cmp('ward_name', filters.ward_name, expect.ward_name);
  cmp('district_name', filters.district_name, expect.district_name);

  if (expect.amenities) {
    for (const a of expect.amenities) {
      if (!filters.amenities.includes(a)) fails.push(`thiếu amenity ${a}`);
    }
  }

  if (extraction && (expect.geo_mode !== undefined || expect.radius_km !== undefined)) {
    cmp('geo_mode', extraction.geo_mode, expect.geo_mode);

    if (expect.radius_km !== undefined) {
      cmp('radius_km', extraction.geo?.radius_km ?? null, expect.radius_km);
      cmp('radius_source', extraction.geo?.radius_source ?? null, expect.radius_source);
    }

    if (expect.center_includes) {
      const name = extraction.geo?.center.name ?? '';
      if (!normalizeText(name).includes(normalizeText(expect.center_includes))) {
        fails.push(`tâm: mong chứa "${expect.center_includes}" nhận "${name || '(không có)'}"`);
      }
    }

    if (expect.unmatched && filters.unmatched_terms.length === 0) {
      fails.push('mong có unmatched_terms cho địa danh lạ');
    }
  }

  return fails;
};

/**
 * Bất biến của kết quả: mọi tin phải nằm trong khoảng giá/diện tích đã lọc.
 * (Giá có thể được nới lỏng, nên dùng cận trên ĐÃ NỚI nếu có.)
 * Null ở DB (không rõ giá/diện tích) thì bỏ qua — SQL đã loại các dòng đó.
 */
const checkResultRanges = (
  hits: SearchHit[],
  extraction: ExtractionResult,
  relaxed: Array<{ field: string; from: string; to: string }>,
): string[] => {
  const fails: string[] = [];

  const relaxedPriceMax = [...relaxed].reverse().find((r) => r.field === 'price_max');
  const priceMax =
    relaxedPriceMax !== undefined ? Number(relaxedPriceMax.to) : extraction.filters.price_max;
  const priceMin = extraction.filters.price_min;
  const { area_min: areaMin, area_max: areaMax } = extraction.filters;

  for (const hit of hits) {
    if (hit.price !== null) {
      if (priceMin !== null && hit.price < priceMin) {
        fails.push(`post ${hit.post_id}: giá ${hit.price} < price_min ${priceMin}`);
      }
      if (priceMax !== null && hit.price > priceMax) {
        fails.push(`post ${hit.post_id}: giá ${hit.price} > price_max ${priceMax}`);
      }
    }

    if (hit.area_size !== null) {
      if (areaMin !== null && hit.area_size < areaMin) {
        fails.push(`post ${hit.post_id}: diện tích ${hit.area_size} < area_min ${areaMin}`);
      }
      if (areaMax !== null && hit.area_size > areaMax) {
        fails.push(`post ${hit.post_id}: diện tích ${hit.area_size} > area_max ${areaMax}`);
      }
    }
  }

  return fails;
};

/**
 * Bất biến giới tính: khi người dùng yêu cầu "phòng cho nam" thì không được trả
 * tin ghi rõ chỉ dành cho nữ (và ngược lại).
 */
const checkResultGender = (
  hits: SearchHit[],
  filters: SearchFilters,
  contentById: Map<number, string>,
): string[] => {
  if (filters.gender === null) return [];

  const phrases = filters.gender === 'male' ? FEMALE_ONLY_PATTERNS : MALE_ONLY_PATTERNS;
  const fails: string[] = [];

  for (const hit of hits) {
    const text = normalizeText(`${hit.title ?? ''} ${contentById.get(hit.post_id) ?? ''}`);
    const bad = phrases.find((p) => text.includes(p));
    if (bad) {
      fails.push(`post ${hit.post_id} dành cho giới tính khác ("${bad}"): ${hit.title}`);
    }
  }

  return fails;
};

const main = async () => {
  const withSearch = process.argv.includes('--with-search');
  const verbose = process.argv.includes('--verbose');

  const wards = await prisma.wards.findMany({ select: { ward_name: true } });
  const validWards = new Set(wards.map((w) => w.ward_name));

  console.log('='.repeat(100));
  console.log(`LLM: ${isLlmConfigured() ? 'ĐÃ cấu hình' : 'CHƯA cấu hình -> dùng rule-based'}`);
  console.log(`Số câu test: ${CASES.length}`);
  console.log('='.repeat(100));

  let passed = 0;
  let schemaErrors = 0;
  let hallucinatedWards = 0;
  let rangeViolations = 0;
  let genderViolations = 0;

  for (const [i, testCase] of CASES.entries()) {
    const idx = `${i + 1}`.padStart(2, ' ');
    const extraction = await extractFilters(
      testCase.q,
      testCase.ruleOnly ? { useLlm: false } : {},
    );
    const filters = extraction.filters;

    // 1) Schema: bộ lọc phải parse được bằng zod
    const schemaCheck = validateRawFilters({
      price_max: filters.price_max,
      price_min: filters.price_min,
      area_min: filters.area_min,
      area_max: filters.area_max,
      bedrooms: filters.bedrooms,
      bathrooms: filters.bathrooms,
      ward_name: filters.ward_name,
      district_name: filters.district_name,
      amenities: filters.amenities,
      post_type: filters.post_type,
      gender: filters.gender,
      semantic_query: filters.semantic_query,
      unmatched_terms: filters.unmatched_terms,
    });
    const schemaOk = schemaCheck.success;
    if (!schemaOk) schemaErrors += 1;

    // 2) Không được bịa phường
    const wardOk = filters.ward_name === null || validWards.has(filters.ward_name);
    if (!wardOk) hallucinatedWards += 1;

    // 3) Kỳ vọng
    const fails = checkCase(filters, testCase.expect, extraction);
    const ok = fails.length === 0 && schemaOk && wardOk;
    if (ok) passed += 1;

    const hint = extraction.landmark_hints.map((h) => h.ward_name).join(' / ');
    console.log(`\n[${idx}] ${testCase.q}`);
    console.log(
      `     ${ok ? 'PASS' : 'FAIL'} | nguồn=${extraction.source} | ` +
        `giá=${money(filters.price_min)}..${money(filters.price_max)} | ` +
        `dt=${filters.area_min ?? '-'}..${filters.area_max ?? '-'} | ` +
        `pn=${filters.bedrooms ?? '-'} | ward=${filters.ward_name ?? '-'} | q=${filters.district_name ?? '-'}`,
    );
    if (testCase.ruleOnly) {
      console.log(
        `     geo: mode=${extraction.geo_mode} | bán kính=${extraction.geo?.radius_km ?? '-'} ` +
          `(${extraction.geo?.radius_source ?? '-'}) | tâm=${extraction.geo?.center.name ?? '-'}`,
      );
    }
    if (filters.amenities.length > 0) console.log(`     tiện ích: ${filters.amenities.join(', ')}`);
    if (filters.unmatched_terms.length > 0)
      console.log(`     không có cột: ${filters.unmatched_terms.join(', ')}`);
    if (hint) console.log(`     gợi ý phường: ${hint}`);
    if (filters.semantic_query) console.log(`     semantic: "${filters.semantic_query}"`);
    if (!schemaOk) console.log(`     LỖI SCHEMA: ${JSON.stringify(schemaCheck.error?.issues)}`);
    if (!wardOk) console.log(`     LỖI: ward_name không có trong DB -> ${filters.ward_name}`);
    for (const f of fails) console.log(`     LỖI: ${f}`);
    if (verbose) console.log(`     notes: ${extraction.notes.join(' | ') || '(không có)'}`);

    if (withSearch) {
      const result = await hybridSearch({
        filters: {
          ...filters,
          ward_id: extraction.landmark_hints[0]?.ward_id ?? null,
          ward_ids: extraction.ward_ids,
        },
        originalQuery: testCase.q,
        wardHintId: extraction.landmark_hints[0]?.ward_id ?? null,
        geo: extraction.geo
          ? {
              lat: extraction.geo.center.lat,
              lng: extraction.geo.center.lng,
              radiusKm: extraction.geo.radius_km,
            }
          : null,
        distanceWeight: extraction.location_only ? 0.6 : 0.2,
        limit: 5,
        offset: 0,
      });
      const top = result.hits[0];
      console.log(
        `     -> ${result.hits.length} kết quả | vector=${result.vectorUsed} | ` +
          `db=${result.dbMs}ms` +
          (top
            ? ` | top1: "${(top.title ?? '').slice(0, 50)}" sim=${top.similarity}` +
              (top.distance_km !== null ? ` | cách ${top.distance_text}` : '')
            : ''),
      );
      const radiusRelaxed = result.relaxed.find((r) => r.field === 'radius_km');
      if (extraction.geo && !radiusRelaxed) {
        const violations = result.hits.filter(
          (hit) => hit.distance_km === null || hit.distance_km > extraction.geo!.radius_km + 1e-9,
        );
        if (violations.length > 0) {
          console.log(`     LỖI: ${violations.length} kết quả nằm ngoài bán kính`);
        }
      }

      const rangeFails = checkResultRanges(result.hits, extraction, result.relaxed);
      if (rangeFails.length > 0) {
        rangeViolations += 1;
        for (const fail of rangeFails.slice(0, 3)) console.log(`     LỖI RANGE: ${fail}`);
      }

      // Giới tính: chỉ kiểm khi bộ lọc giới tính CHƯA bị nới lỏng
      const genderRelaxed = result.relaxed.some((r) => r.field === 'gender');
      if (!genderRelaxed && extraction.filters.gender !== null) {
        const ids = result.hits.map((h) => h.post_id);
        const rows = await prisma.posts.findMany({
          where: { post_id: { in: ids } },
          select: { post_id: true, content: true },
        });
        const contentById = new Map(rows.map((r) => [r.post_id, r.content ?? '']));
        const genderFails = checkResultGender(result.hits, extraction.filters, contentById);
        if (genderFails.length > 0) {
          genderViolations += 1;
          for (const fail of genderFails.slice(0, 3)) console.log(`     LỖI GIỚI TÍNH: ${fail}`);
        }
      }
      if (result.relaxed.length > 0)
        console.log(`     -> đã nới: ${result.relaxed.map((r) => r.field).join(', ')}`);
      if (result.warnings.length > 0)
        console.log(`     -> cảnh báo: ${result.warnings.join(' | ')}`);
    }
  }

  console.log('\n' + '='.repeat(100));
  console.log(
    `KẾT QUẢ: ${passed}/${CASES.length} PASS | schema lỗi: ${schemaErrors} | bịa phường: ${hallucinatedWards}` +
      (withSearch ? ` | vi phạm khoảng giá/diện tích: ${rangeViolations}` : '') +
      (withSearch ? ` | vi phạm giới tính: ${genderViolations}` : ''),
  );
  console.log('='.repeat(100));

  await prisma.$disconnect();
  process.exit(passed === CASES.length && rangeViolations === 0 && genderViolations === 0 ? 0 : 1);
};

main().catch(async (err) => {
  console.error('Lỗi chạy test:', err);
  await prisma.$disconnect();
  process.exit(1);
});
