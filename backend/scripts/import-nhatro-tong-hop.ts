/**
 * Import tin đăng nhà trọ đã cào sẵn (file `nhatro_tong_hop.csv`) vào database.
 *
 * CSV gốc có các cột: "", id, price, area, district, lat, lon, desc, page, type
 *   - `area`  : KHÔNG phải diện tích, mà là mã khu vực (map 1-1 với quận/huyện)
 *   - `type`  : luôn = 0 (không dùng)
 *   - `page`  : số trang lúc cào (không dùng)
 *   - `desc`  : mô tả đầy đủ, thường chứa cả địa chỉ + diện tích + nội thất
 *
 * Cách chạy (từ thư mục backend/):
 *   npx tsx scripts/import-nhatro-tong-hop.ts --dry-run
 *   npx tsx scripts/import-nhatro-tong-hop.ts --file ../data/nhatro_tong_hop.csv
 *   npx tsx scripts/import-nhatro-tong-hop.ts --limit 50
 *   npx tsx scripts/import-nhatro-tong-hop.ts --no-embed   # không sinh embedding
 *
 * Đặc điểm:
 *   - Idempotent theo `Posts.external_id` (= cột `id` của CSV) nên chạy lại an toàn.
 *   - Mỗi tin tạo Addresses + Rooms + RoomFeatures + Posts + Media trong 1 transaction.
 *   - Phường được suy ra từ mô tả (khớp tên phường/xã trong quận) hoặc theo toạ độ
 *     gần nhất trong số các phường của quận đó.
 *   - Ảnh: CSV không có ảnh nên sinh ảnh placeholder picsum.photos (deterministic).
 *   - Cuối lần chạy tự sinh embedding cho tin mới (cần tools/embedding_service.py).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { DISTRICT_WARD_IDS } from '../src/search/landmark-map.js';
import { syncPostEmbeddings } from '../src/search/post-embedding.service.js';

const prisma = new PrismaClient();

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEFAULT_FILE = path.join(PROJECT_ROOT, 'data', 'nhatro_tong_hop.csv');

/** Giá thuê hợp lý (VND/tháng) — ngoài khoảng này là lỗi cào dữ liệu. */
const MIN_PRICE = 500_000;
const MAX_PRICE = 50_000_000;
const HANOI_BBOX = { minLat: 20.5, maxLat: 21.5, minLng: 105.2, maxLng: 106.2 };

/** Parser CSV tối giản theo RFC 4180 (hỗ trợ ngoặc kép + xuống dòng trong ô). */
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

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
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

function toRows(text: string): Record<string, string>[] {
  const table = parseCsv(text);
  if (table.length < 2) return [];
  const header = (table[0] ?? []).map((h) => h.trim());
  return table.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    header.forEach((key, idx) => {
      obj[key] = (cells[idx] ?? '').trim();
    });
    return obj;
  });
}

/** Bỏ dấu tiếng Việt + lowercase + gộp khoảng trắng. */
function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const round1 = (n: number) => Math.round(n * 10) / 10;

function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const lat1 = (aLat * Math.PI) / 180;
  const lat2 = (bLat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

interface WardInfo {
  wardId: number;
  wardName: string;
  core: string;
  normCore: string;
  lat: number | null;
  lng: number | null;
}

function makeTitle(desc: string, wardName: string, districtName: string, areaSqm: number | null): string {
  const cleaned = desc.replace(/\r/g, '').replace(/^(Dự án|Thông tin chi tiết)\s*:\s*/i, '').trim();
  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let base = (lines[0] ?? '').replace(/^(Dự án|Thông tin chi tiết)\s*:\s*/i, '').replace(/^[-*•\s]+/, '');
  if (base.length < 20) {
    base = lines.find((l) => l.length >= 20) ?? '';
  }

  if (base.length < 20) {
    const areaText = areaSqm ? `${areaSqm}m² ` : '';
    return `Cho thuê phòng trọ ${areaText}tại ${wardName}, ${districtName}`.replace(/\s+/g, ' ').trim();
  }

  if (base.length > 95) {
    const cut = base.slice(0, 95);
    const lastSpace = cut.lastIndexOf(' ');
    base = `${(lastSpace > 60 ? cut.slice(0, lastSpace) : cut).trim()}…`;
  }
  return base;
}

/** Diện tích (m²) nhắc trong mô tả — lấy số đầu tiên trong khoảng hợp lý. */
function extractAreaSqm(desc: string): number | null {
  const re = /(\d+(?:[.,]\d+)?)\s*(?:m2|m²|mét vuông|met vuong)(?![a-z0-9])/gi;
  for (const m of desc.matchAll(re)) {
    const raw = Number((m[1] ?? '').replace(',', '.'));
    if (Number.isFinite(raw) && raw >= 6 && raw <= 300) return round1(raw);
  }
  return null;
}

function extractSmallInt(text: string, re: RegExp, min: number, max: number): number | null {
  const m = re.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

interface DistrictInfo {
  key: string;
  name: string;
  wards: WardInfo[];
}

function districtKeyOf(raw: string): string | null {
  const stripped = raw
    .replace(/^(Quận|Quận\.|Huyện|Huyện\.|Thị xã|Thành phố|Q\.|H\.)\s*/i, '')
    .trim();
  const key = norm(stripped);
  return key && DISTRICT_WARD_IDS[key] ? key : null;
}

function resolveWard(
  desc: string,
  district: DistrictInfo,
  lat: number | null,
  lng: number | null,
): WardInfo | null {
  const candidates = district.wards;
  if (candidates.length === 0) return null;

  // 1) Khớp tên phường/xã xuất hiện trong mô tả (chỉ xét phường thuộc quận này)
  const text = ` ${norm(desc)} `;
  let best: { ward: WardInfo; score: number } | null = null;
  for (const ward of candidates) {
    if (ward.normCore.length < 4) continue;
    const core = escapeRegExp(ward.normCore);
    const prefixed = new RegExp(`\\b(?:phuong|xa|p)\\s+${core}\\b`);
    const bare = new RegExp(`\\b${core}\\b`);
    const score = prefixed.test(text) ? 2 : bare.test(text) ? 1 : 0;
    if (score === 0) continue;
    if (
      !best ||
      score > best.score ||
      (score === best.score && ward.normCore.length > best.ward.normCore.length)
    ) {
      best = { ward, score };
    }
  }
  if (best) return best.ward;

  // 2) Không nhắc tên -> chọn phường có tâm gần toạ độ tin đăng nhất
  if (lat !== null && lng !== null) {
    let nearest: WardInfo | null = null;
    let nearestKm = Infinity;
    for (const ward of candidates) {
      if (ward.lat === null || ward.lng === null) continue;
      const km = haversineKm(lat, lng, ward.lat, ward.lng);
      if (km < nearestKm) {
        nearestKm = km;
        nearest = ward;
      }
    }
    if (nearest) return nearest;
  }

  return candidates[0] ?? null;
}

async function main() {
  const args = process.argv.slice(2);
  const fileArgIdx = args.indexOf('--file');
  const limitArgIdx = args.indexOf('--limit');
  const dryRun = args.includes('--dry-run');

  const filePath = fileArgIdx !== -1 ? (args[fileArgIdx + 1] as string) : DEFAULT_FILE;
  const limit = limitArgIdx !== -1 ? Number(args[limitArgIdx + 1]) : Infinity;

  console.log(`Đọc CSV: ${filePath}`);
  const text = readFileSync(filePath, 'utf-8');
  let rows = toRows(text);
  if (Number.isFinite(limit)) rows = rows.slice(0, limit);
  console.log(`Số dòng: ${rows.length}${dryRun ? ' (dry-run)' : ''}`);

  // ----- Chủ trọ -----
  const owners = await prisma.users.findMany({
    where: { role_id: 2 },
    select: { user_id: true },
    orderBy: { user_id: 'asc' },
  });
  if (owners.length === 0) throw new Error('Không có user role 2 (chủ trọ) trong DB');

  // ----- Phường + tâm phường (từ Addresses đã có) -----
  const wardRows = await prisma.wards.findMany({ select: { ward_id: true, ward_name: true } });
  const addressRows = await prisma.addresses.findMany({
    select: { ward_id: true, lat: true, lng: true },
  });

  const centroid = new Map<number, { sumLat: number; sumLng: number; n: number }>();
  for (const a of addressRows) {
    const acc = centroid.get(a.ward_id) ?? { sumLat: 0, sumLng: 0, n: 0 };
    acc.sumLat += Number(a.lat);
    acc.sumLng += Number(a.lng);
    acc.n += 1;
    centroid.set(a.ward_id, acc);
  }

  const wards = new Map<number, WardInfo>();
  for (const w of wardRows) {
    const c = centroid.get(w.ward_id);
    const core = w.ward_name.replace(/^(Phường|Xã)\s+/i, '').trim();
    wards.set(w.ward_id, {
      wardId: w.ward_id,
      wardName: w.ward_name,
      core,
      normCore: norm(core),
      lat: c && c.n > 0 ? c.sumLat / c.n : null,
      lng: c && c.n > 0 ? c.sumLng / c.n : null,
    });
  }

  const districts = new Map<string, DistrictInfo>();
  for (const [key, ids] of Object.entries(DISTRICT_WARD_IDS)) {
    const districtWards = ids.map((id) => wards.get(id)).filter((w): w is WardInfo => !!w);
    districts.set(key, { key, name: key, wards: districtWards });
  }
  // Tên hiển thị đúng dấu lấy từ chính CSV
  for (const row of rows) {
    const key = districtKeyOf(row['district'] ?? '');
    if (!key) continue;
    const d = districts.get(key);
    if (d) d.name = (row['district'] ?? d.name).replace(/^(Quận|Huyện)\s+/i, '');
  }

  // ----- Thống kê -----
  const stats = {
    created: 0,
    existed: 0,
    invalidPrice: 0,
    invalidCoord: 0,
    duplicateContent: 0,
    unknownDistrict: 0,
    tooShort: 0,
    failed: 0,
  };
  const seenContent = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Record<string, string>;
    const externalId = (row['id'] ?? '').trim();
    const desc = (row['desc'] ?? '').replace(/\r\n/g, '\n').trim();
    const districtRaw = (row['district'] ?? '').trim();
    const label = `[${i + 1}/${rows.length}] id=${externalId}`;

    if (!externalId) {
      stats.failed++;
      console.warn(`${label} -> bỏ qua: thiếu id`);
      continue;
    }
    if (desc.length < 30) {
      stats.tooShort++;
      continue;
    }

    // Trùng nội dung (cùng tin cào 2 lần) -> bỏ
    const contentHash = createHash('md5').update(norm(desc)).digest('hex');
    if (seenContent.has(contentHash)) {
      stats.duplicateContent++;
      continue;
    }

    const price = Number(row['price']);
    if (!Number.isFinite(price) || price < MIN_PRICE || price > MAX_PRICE) {
      stats.invalidPrice++;
      console.warn(`${label} -> bỏ qua: giá không hợp lệ (${row['price']})`);
      continue;
    }

    const lat = Number(row['lat']);
    const lng = Number(row['lon']);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < HANOI_BBOX.minLat ||
      lat > HANOI_BBOX.maxLat ||
      lng < HANOI_BBOX.minLng ||
      lng > HANOI_BBOX.maxLng
    ) {
      stats.invalidCoord++;
      console.warn(`${label} -> bỏ qua: toạ độ không hợp lệ (${row['lat']}, ${row['lon']})`);
      continue;
    }

    const districtKey = districtKeyOf(districtRaw);
    if (!districtKey) {
      stats.unknownDistrict++;
      console.warn(`${label} -> bỏ qua: không map được quận/huyện "${districtRaw}"`);
      continue;
    }
    const district = districts.get(districtKey) as DistrictInfo;

    const existing = await prisma.posts.findUnique({
      where: { external_id: externalId },
      select: { post_id: true },
    });
    if (existing) {
      stats.existed++;
      seenContent.add(contentHash);
      continue;
    }

    const ward = resolveWard(desc, district, lat, lng);
    if (!ward) {
      stats.failed++;
      console.warn(`${label} -> bỏ qua: quận "${districtRaw}" không có phường nào`);
      continue;
    }

    seenContent.add(contentHash);

    const areaSqm = extractAreaSqm(desc);
    const normalized = ` ${norm(desc)} `;
    const hasAny = (words: string[]) => words.some((w) => normalized.includes(` ${w} `));

    const features = {
      area_size: areaSqm,
      has_wifi: hasAny(['wifi', 'wi fi', 'internet', 'mang internet']),
      has_air_con: hasAny(['dieu hoa', 'may lanh', 'dieu hoa nhiet do']),
      has_parking: hasAny(['de xe', 'cho de xe', 'gui xe', 'bai xe', 'nha xe', 'cho dau xe']),
      furnished: hasAny(['full do', 'noi that', 'day du do dung', 'day du tien nghi']),
      has_balcony: hasAny(['ban cong', 'logia', 'lan can']),
      bedrooms: extractSmallInt(normalized, /\b(\d)\s*(?:pn|phong ngu|ngu)\b/, 1, 6),
      bathrooms: extractSmallInt(normalized, /\b(\d)\s*(?:wc|vs|ve sinh|phong tam)\b/, 1, 5),
      floors: extractSmallInt(normalized, /\b(\d)\s*tang\b/, 1, 12),
      // Thang điểm an ninh 1..5 (không có trong CSV) — chia đều theo id tin
      neighborhood_safety_score: 3 + (Number.parseInt(externalId.slice(-2), 10) % 3),
    };

    const title = makeTitle(desc, ward.wardName, district.name, areaSqm);
    const ownerId = (owners[i % owners.length] as { user_id: number }).user_id;
    const imageUrls = [1, 2, 3].map(
      (n) => `https://picsum.photos/seed/nhatro-${externalId}-${n}/800/600`,
    );

    if (dryRun) {
      stats.created++;
      if (stats.created <= 30) {
        console.log(
          `${label} -> OK | ${district.name}/${ward.wardName} | ${price.toLocaleString('vi-VN')}đ | ${areaSqm ?? '?'}m² | ${title.slice(0, 60)}`,
        );
      }
      continue;
    }

    try {
      await prisma.$transaction(async (tx) => {
        const address = await tx.addresses.create({
          data: {
            ward_id: ward.wardId,
            detail: `${ward.wardName}, ${district.name}, Hà Nội`,
            lat,
            lng,
            // Toạ độ lấy trực tiếp từ nguồn crawl
            geo_source: 'exact',
          },
        });

        const room = await tx.rooms.create({
          data: {
            owner_id: ownerId,
            address_id: address.address_id,
            original_price: price,
            is_rented: false,
          },
        });

        await tx.roomFeatures.create({
          data: {
            room_id: room.room_id,
            area_size: features.area_size,
            has_wifi: features.has_wifi,
            has_air_con: features.has_air_con,
            has_parking: features.has_parking,
            furnished: features.furnished,
            has_balcony: features.has_balcony,
            bedrooms: features.bedrooms,
            bathrooms: features.bathrooms,
            floors: features.floors,
            neighborhood_safety_score: features.neighborhood_safety_score,
          },
        });

        const post = await tx.posts.create({
          data: {
            room_id: room.room_id,
            title,
            content: desc,
            post_type: 'rent',
            external_id: externalId,
            has_ai_images: false,
          },
        });

        await tx.media.createMany({
          data: imageUrls.map((url) => ({
            post_id: post.post_id,
            file_url: url,
            file_type: 'image',
          })),
        });
      });

      stats.created++;
      if (stats.created % 100 === 0) console.log(`... đã tạo ${stats.created} tin`);
    } catch (err) {
      stats.failed++;
      console.error(`${label} -> LỖI:`, err instanceof Error ? err.message : err);
    }
  }

  console.log('\n================ KẾT QUẢ IMPORT ================');
  console.log(`Tạo mới        : ${stats.created}`);
  console.log(`Đã tồn tại     : ${stats.existed}`);
  console.log(`Giá không hợp lệ: ${stats.invalidPrice}`);
  console.log(`Toạ độ lỗi     : ${stats.invalidCoord}`);
  console.log(`Trùng nội dung : ${stats.duplicateContent}`);
  console.log(`Quận lạ        : ${stats.unknownDistrict}`);
  console.log(`Mô tả quá ngắn : ${stats.tooShort}`);
  console.log(`Thất bại       : ${stats.failed}`);

  const [posts, rooms, media, embeddings] = await Promise.all([
    prisma.posts.count(),
    prisma.rooms.count(),
    prisma.media.count(),
    prisma.postEmbeddings.count(),
  ]);
  console.log(
    `DB hiện tại -> Posts: ${posts} | Rooms: ${rooms} | Media: ${media} | Embeddings: ${embeddings}`,
  );

  // Sinh embedding cho tin vừa import để tìm kiếm ngữ nghĩa dùng được ngay.
  // Cần embedding service đang chạy (python tools/embedding_service.py).
  if (!dryRun && stats.created > 0 && !args.includes('--no-embed')) {
    console.log('\nĐang sinh embedding cho tin mới ...');
    const summary = await syncPostEmbeddings({
      missingLimit: stats.created + 50,
      verifyLimit: 0,
    });
    if (summary.unavailable > 0) {
      console.log(
        'Embedding service chưa chạy -> bỏ qua. Bật service rồi chạy lại:\n' +
          '  npm run embed:reindex',
      );
    } else {
      console.log(
        `Embedding: nhúng ${summary.indexed} | bỏ qua ${summary.skipped} | lỗi ${summary.failed}`,
      );
    }
    console.log(`Tổng vector DB: ${await prisma.postEmbeddings.count()}`);
  } else if (!dryRun && stats.created > 0) {
    console.log('Bỏ qua sinh embedding (--no-embed) — chạy sau bằng: npm run embed:reindex');
  }

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
