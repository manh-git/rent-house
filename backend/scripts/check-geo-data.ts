/**
 * Kiểm tra CHẤT LƯỢNG dữ liệu toạ độ trước khi bật tìm theo bán kính.
 *
 * Chạy:
 *   cd backend
 *   npx tsx scripts/check-geo-data.ts
 *   npx tsx scripts/check-geo-data.ts --verbose
 *
 * Kiểm tra:
 *   1. Tỷ lệ tin có toạ độ; toạ độ rác (null, (0,0), ngoài khung Hà Nội).
 *   2. Phân bố geo_source ('exact' | 'ward_centroid').
 *   3. Độ phủ phường: phường nào chưa có tâm, bao nhiêu tin bị ảnh hưởng.
 *   4. Bảng địa danh: toạ độ nằm trong khung Hà Nội, không trùng alias.
 */
import { PrismaClient } from '@prisma/client';
import { HANOI_BBOX, isValidHanoiCoords } from '../src/search/geo.util.js';
import { allLandmarks } from '../src/search/landmark-map.js';

const prisma = new PrismaClient();

const verbose = process.argv.includes('--verbose');

interface SummaryRow {
  total: number;
  has_lat: number;
  null_coord: number;
  zero_coord: number;
  outside_bbox: number;
  min_lat: number | null;
  max_lat: number | null;
  min_lng: number | null;
  max_lng: number | null;
}

interface SourceRow {
  geo_source: string;
  n: number;
}

interface WardCoverageRow {
  wards_total: number;
  wards_with_center: number;
  posts_total: number;
  posts_in_wards_without_center: number;
}

const main = async () => {
  let failures = 0;
  const fail = (message: string) => {
    failures++;
    console.log(`FAIL | ${message}`);
  };

  console.log('='.repeat(90));
  console.log('1. TOẠ ĐỘ TRONG BẢNG Addresses');
  console.log('='.repeat(90));

  const [summary] = await prisma.$queryRawUnsafe<SummaryRow[]>(`
    SELECT COUNT(*)::int AS total,
           COUNT(lat)::int AS has_lat,
           COUNT(*) FILTER (WHERE lat IS NULL OR lng IS NULL)::int AS null_coord,
           COUNT(*) FILTER (WHERE lat = 0 OR lng = 0)::int AS zero_coord,
           COUNT(*) FILTER (
             WHERE lat IS NOT NULL AND lng IS NOT NULL AND (lat <> 0 AND lng <> 0)
               AND NOT (lat BETWEEN ${HANOI_BBOX.minLat} AND ${HANOI_BBOX.maxLat}
                        AND lng BETWEEN ${HANOI_BBOX.minLng} AND ${HANOI_BBOX.maxLng})
           )::int AS outside_bbox,
           MIN(lat)::float8 AS min_lat,
           MAX(lat)::float8 AS max_lat,
           MIN(lng)::float8 AS min_lng,
           MAX(lng)::float8 AS max_lng
    FROM "Addresses"
  `);

  if (!summary) {
    console.log('Không đọc được bảng Addresses');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Tổng địa chỉ        : ${summary.total}`);
  console.log(`Có toạ độ           : ${summary.has_lat}`);
  console.log(`Toạ độ null         : ${summary.null_coord}`);
  console.log(`Toạ độ (0,0)        : ${summary.zero_coord}`);
  console.log(`Ngoài khung Hà Nội  : ${summary.outside_bbox}`);
  console.log(
    `Khoảng              : lat ${summary.min_lat}..${summary.max_lat} | ` +
      `lng ${summary.min_lng}..${summary.max_lng}`,
  );

  if (summary.has_lat === 0) fail('không có toạ độ nào — tìm theo bán kính sẽ rỗng');
  if (summary.zero_coord > 0) fail(`${summary.zero_coord} địa chỉ có toạ độ (0,0)`);
  if (summary.outside_bbox > 0) fail(`${summary.outside_bbox} địa chỉ ngoài khung Hà Nội`);
  if (summary.has_lat < summary.total * 0.98) {
    fail(`chỉ ${summary.has_lat}/${summary.total} địa chỉ có toạ độ (< 98%)`);
  }

  console.log('\n' + '='.repeat(90));
  console.log('2. PHÂN BỐ geo_source');
  console.log('='.repeat(90));

  const sources = await prisma.$queryRawUnsafe<SourceRow[]>(`
    SELECT geo_source, COUNT(*)::int AS n
    FROM "Addresses"
    GROUP BY geo_source
    ORDER BY geo_source
  `);
  for (const row of sources) console.log(`${row.geo_source.padEnd(16)}: ${row.n}`);

  const unknownSources = sources.filter(
    (row) => row.geo_source !== 'exact' && row.geo_source !== 'ward_centroid',
  );
  if (unknownSources.length > 0) {
    fail(`geo_source lạ: ${unknownSources.map((r) => r.geo_source).join(', ')}`);
  }

  console.log('\n' + '='.repeat(90));
  console.log('3. ĐỘ PHỦ TÂM PHƯỜNG');
  console.log('='.repeat(90));

  const [coverage] = await prisma.$queryRawUnsafe<WardCoverageRow[]>(`
    WITH centroids AS (
      SELECT a.ward_id
      FROM "Addresses" a
      WHERE a.lat IS NOT NULL AND a.lng IS NOT NULL
        AND a.lat <> 0 AND a.lng <> 0
        AND a.lat BETWEEN ${HANOI_BBOX.minLat} AND ${HANOI_BBOX.maxLat}
        AND a.lng BETWEEN ${HANOI_BBOX.minLng} AND ${HANOI_BBOX.maxLng}
      GROUP BY a.ward_id
    )
    SELECT (SELECT COUNT(*) FROM "Wards")::int AS wards_total,
           (SELECT COUNT(*) FROM centroids)::int AS wards_with_center,
           (SELECT COUNT(*) FROM "Posts")::int AS posts_total,
           (SELECT COUNT(*)
              FROM "Posts" p
              JOIN "Rooms" r ON r."room_id" = p."room_id"
              JOIN "Addresses" a ON a."address_id" = r."address_id"
             WHERE a.ward_id NOT IN (SELECT ward_id FROM centroids))::int
             AS posts_in_wards_without_center
  `);

  if (coverage) {
    console.log(`Phường có tâm       : ${coverage.wards_with_center}/${coverage.wards_total}`);
    console.log(`Tin ở phường không tâm: ${coverage.posts_in_wards_without_center}`);
    if (coverage.wards_with_center === 0) fail('không có phường nào có tâm');
  }

  if (verbose) {
    const missing = await prisma.$queryRawUnsafe<Array<{ ward_id: number; ward_name: string }>>(`
      SELECT w.ward_id, w.ward_name
      FROM "Wards" w
      WHERE NOT EXISTS (
        SELECT 1 FROM "Addresses" a
        WHERE a.ward_id = w.ward_id
          AND a.lat IS NOT NULL AND a.lng IS NOT NULL
          AND a.lat <> 0 AND a.lng <> 0
          AND a.lat BETWEEN ${HANOI_BBOX.minLat} AND ${HANOI_BBOX.maxLat}
          AND a.lng BETWEEN ${HANOI_BBOX.minLng} AND ${HANOI_BBOX.maxLng}
      )
      ORDER BY w.ward_id
    `);
    console.log('\nPhường chưa có tâm:');
    for (const row of missing) console.log(`  - ${row.ward_id}: ${row.ward_name}`);
  }

  console.log('\n' + '='.repeat(90));
  console.log('4. BẢNG ĐỊA DANH');
  console.log('='.repeat(90));

  const landmarks = allLandmarks();
  const byKind = new Map<string, number>();
  const aliasOwner = new Map<string, string>();
  const duplicateAliases: string[] = [];

  for (const entry of landmarks) {
    byKind.set(entry.kind, (byKind.get(entry.kind) ?? 0) + 1);

    if (!isValidHanoiCoords(entry.lat, entry.lng)) {
      fail(`địa danh "${entry.name}" có toạ độ ngoài khung Hà Nội`);
    }

    for (const key of entry.keys) {
      const owner = aliasOwner.get(key);
      if (owner && owner !== entry.name) {
        duplicateAliases.push(`${key} -> ${owner} / ${entry.name}`);
      }
      aliasOwner.set(key, entry.name);
    }
  }

  console.log(`Tổng địa danh: ${landmarks.length} (${aliasOwner.size} alias)`);
  for (const [kind, count] of [...byKind.entries()].sort()) {
    console.log(`  ${kind.padEnd(12)}: ${count}`);
  }
  if (duplicateAliases.length > 0) {
    fail(`alias trùng: ${duplicateAliases.slice(0, 5).join('; ')}`);
  }
  if (landmarks.length < 40) fail(`chỉ có ${landmarks.length} địa danh (< 40)`);

  console.log('\n' + '='.repeat(90));
  console.log(failures === 0 ? 'KẾT QUẢ: dữ liệu toạ độ ĐẠT' : `KẾT QUẢ: ${failures} LỖI`);
  console.log('='.repeat(90));

  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
};

main().catch(async (err) => {
  console.error('Lỗi chạy kiểm tra:', err);
  await prisma.$disconnect();
  process.exit(1);
});
