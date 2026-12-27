/**
 * Test tính năng TÌM THEO BÁN KÍNH.
 *
 * Chạy:
 *   cd backend
 *   npx tsx scripts/test-geo-search.ts            # test parser + DB integration
 *   npx tsx scripts/test-geo-search.ts --no-search  # chỉ test parser (không cần DB/embedding)
 *   npx tsx scripts/test-geo-search.ts --verbose
 *
 * Kiểm tra 3 tầng:
 *  1. PARSER THUẦN: bán kính, diện tích vs khoảng cách, "3-5km", "30m", "25m2"...
 *  2. TRÍCH XUẤT: 15 câu gắn nhãn geo -> mode / bán kính / tâm (toạ độ tra bảng).
 *  3. TÌM KIẾM THẬT: mọi kết quả phải có distance_km <= bán kính (100%),
 *     kèm so sánh độ phủ với một truy vấn SQL độc lập.
 *
 * Luôn dùng rule-based (useLlm=false) để kết quả tất định.
 */
import { PrismaClient } from '@prisma/client';
import { extractFilters } from '../src/search/filters.service.js';
import { hybridSearch } from '../src/search/hybrid-search.service.js';
import { normalizeText } from '../src/search/vn-extract.util.js';
import {
  formatDistance,
  haversineKm,
  parseRadiusKm,
  relaxRadiusKm,
} from '../src/search/geo.util.js';
import type { AmenityKey, ExtractionResult } from '../src/search/types.js';
import { GEO_CASES, type GeoCase } from './geo-cases.js';

const prisma = new PrismaClient();

// ─────────────────────────────────────────────────────────────────────────────
// 1. PARSER THUẦN
// ─────────────────────────────────────────────────────────────────────────────

interface ParserCase {
  q: string;
  radius: number | null;
  note: string;
}

const PARSER_CASES: ParserCase[] = [
  { q: 'phòng gần Bách Khoa', radius: null, note: 'không có số -> null (mặc định 3 km do tầng trên)' },
  { q: 'cách RMIT 500m', radius: 0.5, note: 'm sau "cách" là khoảng cách' },
  { q: 'cách bến xe Giáp Bát 500 mét', radius: 0.5, note: '"mét" sau "cách"' },
  { q: 'bán kính 2km', radius: 2, note: 'km' },
  { q: 'trong vòng 1,5 km', radius: 1.5, note: 'dấu phẩy thập phân' },
  { q: '3-5km quanh Mỹ Đình', radius: 5, note: 'khoảng -> lấy cận trên' },
  { q: 'từ 2 đến 4 km quanh Hồ Gươm', radius: 4, note: 'khoảng -> lấy cận trên' },
  { q: 'phòng 25m2 gần Bách Khoa', radius: null, note: 'm2 là DIỆN TÍCH' },
  { q: 'phòng 30 m² gần Bách Khoa', radius: null, note: 'm² là diện tích' },
  { q: 'phòng 30 mét vuông gần Bách Khoa', radius: null, note: 'mét vuông là diện tích' },
  { q: 'phòng 30m cách Bách Khoa 2km', radius: 2, note: '"30m" là diện tích, 2km mới là bán kính' },
  { q: 'phòng 30m gần Bách Khoa', radius: null, note: '"30m" không đứng sau "cách/bán kính"' },
  { q: 'quanh Hồ Gươm 12km', radius: 10, note: 'chặn trần 10 km' },
  { q: 'cách 100m', radius: 0.3, note: 'chặn sàn 0.3 km' },
  { q: 'phòng 2 cây số quanh Mỹ Đình', radius: 2, note: '"cây số" = km' },
];

let parserFailed = 0;

for (const testCase of PARSER_CASES) {
  const parsed = parseRadiusKm(normalizeText(testCase.q));
  const got = parsed?.km ?? null;
  const ok = got === testCase.radius;
  if (!ok) parserFailed++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} | radius=${String(got).padEnd(5)} | ${testCase.q}` +
      `  (${testCase.note})`,
  );
}

// formatDistance
const formatCases: Array<[number, string]> = [
  [0.85, '850 m'],
  [1.234, '1,2 km'],
  [3, '3,0 km'],
  [0.05, '50 m'],
];
for (const [km, expected] of formatCases) {
  const got = formatDistance(km);
  const ok = got === expected;
  if (!ok) parserFailed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} | formatDistance(${km}) = "${got}" (mong "${expected}")`);
}

// relaxRadiusKm
if (relaxRadiusKm(3) !== 4.5 || relaxRadiusKm(8) !== 10) {
  parserFailed++;
  console.log('FAIL | relaxRadiusKm phải là ×1.5 và chặn 10 km');
} else {
  console.log('PASS | relaxRadiusKm ×1.5, trần 10 km');
}

// haversine đối chiếu một cặp đã biết: Bách Khoa -> Hồ Gươm ~ 2.7 km
const bkToHoGuom = haversineKm({ lat: 21.0055, lng: 105.8436 }, { lat: 21.0288, lng: 105.8525 });
console.log(
  `${bkToHoGuom > 1.5 && bkToHoGuom < 3.5 ? 'PASS' : 'FAIL'} | ` +
    `Bách Khoa -> Hồ Gươm = ${bkToHoGuom.toFixed(2)} km`,
);
if (!(bkToHoGuom > 1.5 && bkToHoGuom < 3.5)) parserFailed++;

// ─────────────────────────────────────────────────────────────────────────────
// 2. TRÍCH XUẤT 15 CÂU GẮN NHÃN GEO
// ─────────────────────────────────────────────────────────────────────────────

const checkExtraction = (testCase: GeoCase, extraction: ExtractionResult): string[] => {
  const fails: string[] = [];
  const { geo, geo_mode } = extraction;

  if (geo_mode !== testCase.mode) {
    fails.push(`mode: mong ${testCase.mode}, nhận ${geo_mode}`);
  }

  if (testCase.radius_km !== null) {
    if (!geo) {
      fails.push('thiếu geo');
    } else {
      if (geo.radius_km !== testCase.radius_km) {
        fails.push(`radius: mong ${testCase.radius_km}, nhận ${geo.radius_km}`);
      }
      if (geo.radius_source !== testCase.radius_source) {
        fails.push(`radius_source: mong ${testCase.radius_source}, nhận ${geo.radius_source}`);
      }
      if (testCase.center_includes) {
        const name = geo.center.name;
        if (!normalizeText(name).includes(normalizeText(testCase.center_includes))) {
          fails.push(`tâm: mong chứa "${testCase.center_includes}", nhận "${name}"`);
        }
      }
      if (!Number.isFinite(geo.center.lat) || !Number.isFinite(geo.center.lng)) {
        fails.push('toạ độ tâm không hợp lệ');
      }
    }
  }

  if (testCase.price_max !== undefined && extraction.filters.price_max !== testCase.price_max) {
    fails.push(`price_max: mong ${testCase.price_max}, nhận ${extraction.filters.price_max}`);
  }
  if (testCase.area_min !== undefined && extraction.filters.area_min !== testCase.area_min) {
    fails.push(`area_min: mong ${testCase.area_min}, nhận ${extraction.filters.area_min}`);
  }
  if (testCase.ward_name !== undefined && extraction.filters.ward_name !== testCase.ward_name) {
    fails.push(`ward_name: mong ${testCase.ward_name}, nhận ${extraction.filters.ward_name}`);
  }
  for (const amenity of testCase.amenities ?? []) {
    if (!extraction.filters.amenities.includes(amenity)) fails.push(`thiếu tiện ích ${amenity}`);
  }
  if (testCase.unmatched) {
    const unmatched = extraction.filters.unmatched_terms;
    if (unmatched.length === 0) fails.push('mong có unmatched_terms cho địa danh lạ');
  }

  return fails;
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. TÌM KIẾM THẬT + ĐỘ PHỦ
// ─────────────────────────────────────────────────────────────────────────────

interface SqlCountRow {
  n: number;
}

/** Đếm độc lập bằng SQL (không dùng code xếp hạng) số tin trong bán kính + giá. */
const countEligible = async (
  geo: { lat: number; lng: number; radiusKm: number },
  priceMax: number | null,
): Promise<number> => {
  const rows = await prisma.$queryRawUnsafe<SqlCountRow[]>(
    `
    SELECT COUNT(*)::int AS n
    FROM "Posts" p
    JOIN "Rooms" r ON r."room_id" = p."room_id"
    JOIN "Addresses" ad ON ad."address_id" = r."address_id"
    WHERE ad."lat"::float8 BETWEEN $1 AND $2
      AND ad."lng"::float8 BETWEEN $3 AND $4
      AND 6371 * 2 * ASIN(SQRT(
            POWER(SIN(RADIANS(ad."lat"::float8 - $5) / 2), 2) +
            COS(RADIANS($5)) * COS(RADIANS(ad."lat"::float8)) *
            POWER(SIN(RADIANS(ad."lng"::float8 - $6) / 2), 2)
          )) <= $7
      AND ($8::float8 IS NULL OR COALESCE(r."discount_price", r."original_price")::float8 <= $8)
    `,
    geo.lat - geo.radiusKm / 111.0,
    geo.lat + geo.radiusKm / 111.0,
    geo.lng - geo.radiusKm / (111.0 * Math.cos((geo.lat * Math.PI) / 180)),
    geo.lng + geo.radiusKm / (111.0 * Math.cos((geo.lat * Math.PI) / 180)),
    geo.lat,
    geo.lng,
    geo.radiusKm,
    priceMax,
  );

  return Number(rows[0]?.n ?? 0);
};

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────

const main = async () => {
  const withSearch = !process.argv.includes('--no-search');
  const verbose = process.argv.includes('--verbose');

  console.log('\n' + '='.repeat(90));
  console.log('PHẦN 1 — PARSER THUẦN');
  console.log('='.repeat(90));
  console.log(`${PARSER_CASES.length} ca bán kính + format khoảng cách`);

  let extractFailed = 0;
  let centerMismatch = 0;
  const extractionResults = new Map<string, ExtractionResult>();

  console.log('\n' + '='.repeat(90));
  console.log(`PHẦN 2 — TRÍCH XUẤT ${GEO_CASES.length} CÂU GẮN NHÃN GEO (rule-based)`);
  console.log('='.repeat(90));

  for (const [index, testCase] of GEO_CASES.entries()) {
    const extraction = await extractFilters(testCase.q, { useLlm: false });
    extractionResults.set(testCase.q, extraction);

    const fails = checkExtraction(testCase, extraction);
    if (fails.length > 0) extractFailed++;
    if (fails.some((f) => f.startsWith('tâm'))) centerMismatch++;

    const idx = `${index + 1}`.padStart(2, ' ');
    console.log(`\n[${idx}] ${testCase.q}`);
    console.log(
      `     ${fails.length === 0 ? 'PASS' : 'FAIL'} | mode=${extraction.geo_mode} | ` +
        `bán kính=${extraction.geo?.radius_km ?? '-'} ` +
        `(${extraction.geo?.radius_source ?? '-'}) | ` +
        `tâm=${extraction.geo?.center.name ?? '-'}`,
    );
    if (extraction.geo) {
      console.log(
        `     toạ độ tâm: ${extraction.geo.center.lat.toFixed(4)}, ` +
          `${extraction.geo.center.lng.toFixed(4)} | ward_ids=${extraction.ward_ids?.join(',') ?? '-'} | ` +
          `location_only=${extraction.location_only}`,
      );
    }
    if (extraction.filters.unmatched_terms.length > 0) {
      console.log(`     không ánh xạ được: ${extraction.filters.unmatched_terms.join(', ')}`);
    }
    for (const fail of fails) console.log(`     LỖI: ${fail}`);
    if (verbose) console.log(`     notes: ${extraction.notes.join(' | ')}`);
  }

  let searchFailed = 0;
  let distanceViolations = 0;
  let coverageViolations = 0;
  let totalHits = 0;

  if (withSearch) {
    console.log('\n' + '='.repeat(90));
    console.log('PHẦN 3 — TÌM KIẾM THẬT: distance_km <= radius_km + độ phủ');
    console.log('='.repeat(90));

    for (const testCase of GEO_CASES) {
      const extraction = extractionResults.get(testCase.q);
      if (!extraction?.geo) continue;

      const limit = 20;
      const result = await hybridSearch({
        filters: {
          ...extraction.filters,
          ward_id: extraction.landmark_hints[0]?.ward_id ?? null,
          ward_ids: extraction.ward_ids,
        },
        originalQuery: testCase.q,
        wardHintId: extraction.landmark_hints[0]?.ward_id ?? null,
        geo: {
          lat: extraction.geo.center.lat,
          lng: extraction.geo.center.lng,
          radiusKm: extraction.geo.radius_km,
        },
        distanceWeight: extraction.location_only ? 0.6 : 0.2,
        limit,
        offset: 0,
      });

      const radiusRelaxed = result.relaxed.find((r) => r.field === 'radius_km');
      const effectiveRadius = extraction.geo.radius_km;
      const allowedRadius =
        radiusRelaxed && radiusRelaxed.to !== 'không giới hạn'
          ? Number(radiusRelaxed.to)
          : radiusRelaxed
            ? Number.POSITIVE_INFINITY
            : effectiveRadius;

      const bad = result.hits.filter(
        (hit) => hit.distance_km === null || hit.distance_km > allowedRadius + 1e-9,
      );
      const hasGeoSource = result.hits.every((hit) => hit.geo_source !== null);
      totalHits += result.hits.length;
      if (bad.length > 0) distanceViolations++;

      // Độ phủ: nếu số tin hợp lệ <= limit thì phải trả về ĐỦ
      const eligible = radiusRelaxed
        ? null
        : await countEligible(
            {
              lat: extraction.geo.center.lat,
              lng: extraction.geo.center.lng,
              radiusKm: extraction.geo.radius_km,
            },
            extraction.filters.price_max,
          );
      const coverageOk = eligible === null || eligible > limit || result.hits.length === eligible;
      if (!coverageOk) coverageViolations++;

      const ok = bad.length === 0 && hasGeoSource && coverageOk;
      if (!ok) searchFailed++;

      console.log(
        `\n${ok ? 'PASS' : 'FAIL'} | ${testCase.q}\n` +
          `     tâm=${extraction.geo.center.name} | bán kính=${effectiveRadius} km | ` +
          `trả ${result.hits.length} tin | tối đa ${Math.max(0, ...result.hits.map((h) => h.distance_km ?? 0)).toFixed(2)} km`,
      );
      if (eligible !== null) {
        console.log(
          `     độ phủ: SQL độc lập=${eligible}, API trả=${result.hits.length}` +
            (eligible > limit ? ` (limit ${limit})` : ''),
        );
      }
      if (radiusRelaxed) console.log(`     đã nới bán kính -> ${radiusRelaxed.to} km`);
      if (bad.length > 0) {
        console.log(`     LỖI: ${bad.length} tin nằm ngoài bán kính`);
      }
      if (!hasGeoSource) console.log('     LỖI: có tin thiếu geo_source');
      if (!coverageOk) console.log('     LỖI: thiếu tin so với truy vấn độc lập');

      if (verbose) {
        for (const hit of result.hits.slice(0, 5)) {
          console.log(
            `       - ${String(hit.distance_km).padEnd(5)} km | ${hit.geo_source} | ` +
              `${(hit.title ?? '').slice(0, 55)}`,
          );
        }
      }
    }
  }

  console.log('\n' + '='.repeat(90));
  console.log(
    `KẾT QUẢ: parser ${PARSER_CASES.length + formatCases.length + 2 - parserFailed}/` +
      `${PARSER_CASES.length + formatCases.length + 2} | ` +
      `trích xuất ${GEO_CASES.length - extractFailed}/${GEO_CASES.length} | ` +
      `tìm kiếm ${withSearch ? `${GEO_CASES.length - extractFailed - searchFailed}/${GEO_CASES.length}` : 'bỏ qua'}`,
  );
  console.log(
    `Vi phạm bán kính: ${distanceViolations} | vi phạm độ phủ: ${coverageViolations} | ` +
      `tổng hit kiểm tra: ${totalHits} | tâm sai lệch: ${centerMismatch}`,
  );
  console.log('='.repeat(90));

  await prisma.$disconnect();

  const failed = parserFailed + extractFailed + searchFailed;
  process.exit(failed === 0 ? 0 : 1);
};

main().catch(async (err) => {
  console.error('Lỗi chạy test:', err);
  await prisma.$disconnect();
  process.exit(1);
});
