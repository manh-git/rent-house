/**
 * Import tin đăng cho thuê trọ từ CSV vào database.
 *
 * CSV do `tools/generate_rental_listings_csv.py` sinh ra.
 *
 * Cách chạy:
 *   npx tsx backend/scripts/import-rental-listings.ts
 *   npx tsx backend/scripts/import-rental-listings.ts --file data/rental_listings_hanoi.csv --limit 20
 *   npx tsx backend/scripts/import-rental-listings.ts --dry-run
 *
 * Đặc điểm:
 *   - Idempotent: bỏ qua tin đã tồn tại (trùng title).
 *   - Mỗi tin tạo: Addresses + Rooms + RoomFeatures + Posts + Media trong 1 transaction.
 *   - Gán chủ trọ theo email trong CSV, fallback về user role 2 đầu tiên.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEFAULT_FILE = path.join(PROJECT_ROOT, 'data', 'rental_listings_hanoi.csv');

interface CsvRow {
  id: string;
  title: string;
  content: string;
  post_type: string;
  ward_name: string;
  address_detail: string;
  lat: string;
  lng: string;
  original_price: string;
  discount_price: string;
  area_size: string;
  bedrooms: string;
  bathrooms: string;
  floors: string;
  has_wifi: string;
  has_air_con: string;
  has_parking: string;
  furnished: string;
  has_balcony: string;
  neighborhood_safety_score: string;
  owner_email: string;
  image_urls: string;
  is_rented: string;
}

/** Parser CSV tối giản theo RFC 4180 (hỗ trợ dấu ngoặc kép và xuống dòng trong ô). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  // Bỏ BOM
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
    } else if (ch === '\r') {
      // bỏ qua, xử lý ở \n
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function toRows(text: string): CsvRow[] {
  const table = parseCsv(text);
  if (table.length < 2) return [];
  const header = (table[0] ?? []).map((h) => h.trim());
  return table.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    header.forEach((key, idx) => {
      obj[key] = (cells[idx] ?? '').trim();
    });
    return obj as unknown as CsvRow;
  });
}

const truthy = (v: string) => v === 'true' || v === '1';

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

  // Map chủ trọ
  const owners = await prisma.users.findMany({
    where: { role_id: 2 },
    select: { user_id: true, email: true },
  });
  if (owners.length === 0) throw new Error('Không có user role 2 (chủ trọ) trong DB');
  const ownerByEmail = new Map(owners.map((o) => [o.email, o.user_id]));
  const fallbackOwner = owners[0]!.user_id;

  // Map phường
  const wards = await prisma.wards.findMany({ select: { ward_id: true, ward_name: true } });
  const wardByName = new Map(wards.map((w) => [w.ward_name, w.ward_id]));

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const label = `[${i + 1}/${rows.length}] ${row.title.slice(0, 55)}`;

    const wardId = wardByName.get(row.ward_name);
    if (!wardId) {
      console.warn(`${label} -> bỏ qua: không tìm thấy phường "${row.ward_name}"`);
      failed++;
      continue;
    }

    const ownerId = ownerByEmail.get(row.owner_email) ?? fallbackOwner;

    const existing = await prisma.posts.findFirst({
      where: { title: row.title },
      select: { post_id: true },
    });
    if (existing) {
      skipped++;
      if (dryRun) console.log(`${label} -> đã tồn tại`);
      continue;
    }

    if (dryRun) {
      created++;
      console.log(`${label} -> sẽ tạo (chủ: ${ownerId}, phường: ${wardId})`);
      continue;
    }

    const lat = Number(row.lat);
    const lng = Number(row.lng);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      console.warn(`${label} -> bỏ qua: toạ độ không hợp lệ`);
      failed++;
      continue;
    }

    const imageUrls = row.image_urls
      .split(';')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);

    try {
      await prisma.$transaction(async (tx) => {
        const address = await tx.addresses.create({
          data: {
            ward_id: wardId,
            detail: row.address_detail,
            lat,
            lng,
            // CSV sinh gán tâm phường ± jitter ~400 m, không phải toạ độ thật
            geo_source: 'ward_centroid',
          },
        });

        const room = await tx.rooms.create({
          data: {
            owner_id: ownerId,
            address_id: address.address_id,
            original_price: Number(row.original_price),
            discount_price: Number(row.discount_price),
            is_rented: truthy(row.is_rented),
          },
        });

        await tx.roomFeatures.create({
          data: {
            room_id: room.room_id,
            area_size: Number(row.area_size),
            bedrooms: Number(row.bedrooms),
            bathrooms: Number(row.bathrooms),
            floors: Number(row.floors),
            has_wifi: truthy(row.has_wifi),
            has_air_con: truthy(row.has_air_con),
            has_parking: truthy(row.has_parking),
            furnished: truthy(row.furnished),
            has_balcony: truthy(row.has_balcony),
            neighborhood_safety_score: Number(row.neighborhood_safety_score),
          },
        });

        const post = await tx.posts.create({
          data: {
            room_id: room.room_id,
            title: row.title,
            content: row.content,
            post_type: row.post_type || 'rent',
            has_ai_images: false,
          },
        });

        if (imageUrls.length > 0) {
          await tx.media.createMany({
            data: imageUrls.map((url) => ({
              post_id: post.post_id,
              file_url: url,
              file_type: 'image',
            })),
          });
        }
      });

      created++;
      if (created % 10 === 0 || created === rows.length) {
        console.log(`... đã tạo ${created} tin`);
      }
    } catch (err) {
      failed++;
      console.error(`${label} -> LỖI:`, err instanceof Error ? err.message : err);
    }
  }

  console.log('\n================ KẾT QUẢ IMPORT ================');
  console.log(`Tạo mới : ${created}`);
  console.log(`Bỏ qua  : ${skipped} (đã tồn tại)`);
  console.log(`Thất bại: ${failed}`);

  const [posts, rooms, media] = await Promise.all([
    prisma.posts.count(),
    prisma.rooms.count(),
    prisma.media.count(),
  ]);
  console.log(`DB hiện tại -> Posts: ${posts} | Rooms: ${rooms} | Media: ${media}`);

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
