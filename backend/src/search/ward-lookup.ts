/**
 * Tra phường/xã trong DB và ghép với bảng tra quận để tạo bộ lọc vị trí.
 *
 * Cũng cung cấp TÂM PHƯỜNG (trung bình toạ độ các địa chỉ của phường) để
 * resolve bán kính: "phòng quanh phường Bạch Mai 2km". Toạ độ luôn lấy từ DB,
 * không bao giờ lấy từ LLM.
 *
 * Cache 10 phút để không query "Wards"/"Addresses" mỗi request.
 */
import { PrismaClient } from '@prisma/client';
import { normalizeText } from './vn-extract.util.js';
import {
  DISTRICT_DISPLAY,
  DISTRICT_WARD_IDS,
  findDistrictMatch,
} from './landmark-map.js';

const prisma = new PrismaClient();

export interface WardRow {
  ward_id: number;
  ward_name: string;
}

interface WardCache {
  at: number;
  wards: WardRow[];
}

const CACHE_TTL_MS = 10 * 60 * 1000;
let cache: WardCache | null = null;
let centerCache: { at: number; centers: WardCenter[] } | null = null;

export interface WardCenter {
  ward_id: number;
  ward_name: string;
  lat: number;
  lng: number;
  /** Số địa chỉ dùng để tính tâm — càng nhỏ càng kém tin cậy. */
  address_count: number;
}

export const getWards = async (): Promise<WardRow[]> => {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.wards;

  const wards = await prisma.wards.findMany({
    select: { ward_id: true, ward_name: true },
    orderBy: { ward_id: 'asc' },
  });

  cache = { at: Date.now(), wards };
  return wards;
};

/** "Phường Văn Miếu - Quốc Tử Giám" -> "van mieu quoc tu giam" */
const toWardKey = (wardName: string): string =>
  normalizeText(wardName)
    .replace(/^(phuong|xa|thi tran|thi xa)\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const isWordBounded = (haystack: string, needle: string): boolean => {
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(haystack);
};

/** Tìm phường được nêu RÕ RÀNG trong câu (khớp dài nhất thắng). */
export const findWardInText = async (normalizedQuery: string): Promise<WardRow | null> => {
  const wards = await getWards();

  const candidates = wards
    .map((w) => ({ ward: w, key: toWardKey(w.ward_name) }))
    .filter((c) => c.key.length >= 4)
    .sort((a, b) => b.key.length - a.key.length);

  for (const { ward, key } of candidates) {
    if (isWordBounded(normalizedQuery, key)) return ward;
  }

  return null;
};

/**
 * Chỉ khớp khi người dùng ghi rõ "phường X" / "xã X" / "P. X".
 * Dùng để phân biệt "phường Cầu Giấy" (một phường) với "quận Cầu Giấy" (cả quận).
 */
export const findExplicitWardInText = async (
  normalizedQuery: string,
): Promise<WardRow | null> => {
  const wards = await getWards();

  const candidates = wards
    .map((w) => ({ ward: w, key: toWardKey(w.ward_name) }))
    .filter((c) => c.key.length >= 3)
    .sort((a, b) => b.key.length - a.key.length);

  for (const { ward, key } of candidates) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `(^|[^a-z0-9])(phuong|xa|thi tran|thi xa|p\\.?)\\s*${escaped}([^a-z0-9]|$)`,
    );
    if (re.test(normalizedQuery)) return ward;
  }

  return null;
};

export interface ResolvedLocation {
  /** Tên phường nêu rõ (nếu có). */
  ward_name: string | null;
  ward_id: number | null;
  /** Tên quận/huyện nêu rõ (nếu có). */
  district_name: string | null;
  /** Danh sách ward_id dùng làm lọc CỨNG. Rỗng/null = không lọc theo vị trí. */
  ward_ids: number[] | null;
}

/**
 * Tâm các phường, tính bằng trung bình toạ độ các địa chỉ của phường.
 *
 * Bỏ toạ độ rác: null, (0,0), ngoài khung Hà Nội. Phường chưa có địa chỉ
 * hợp lệ sẽ không xuất hiện trong danh sách.
 */
export const getWardCenters = async (): Promise<WardCenter[]> => {
  if (centerCache && Date.now() - centerCache.at < CACHE_TTL_MS) return centerCache.centers;

  const rows = await prisma.$queryRawUnsafe<
    Array<{ ward_id: number; ward_name: string; lat: number; lng: number; n: number }>
  >(`
    SELECT w."ward_id" AS ward_id,
           w."ward_name" AS ward_name,
           AVG(a."lat"::float8) AS lat,
           AVG(a."lng"::float8) AS lng,
           COUNT(a."address_id")::int AS n
    FROM "Wards" w
    JOIN "Addresses" a ON a."ward_id" = w."ward_id"
    WHERE a."lat" IS NOT NULL
      AND a."lng" IS NOT NULL
      AND a."lat" <> 0
      AND a."lng" <> 0
      AND a."lat" BETWEEN 20.5 AND 21.4
      AND a."lng" BETWEEN 105.2 AND 106.2
    GROUP BY w."ward_id", w."ward_name"
    ORDER BY w."ward_id"
  `);

  const centers: WardCenter[] = rows.map((row) => ({
    ward_id: Number(row.ward_id),
    ward_name: row.ward_name,
    lat: Number(row.lat),
    lng: Number(row.lng),
    address_count: Number(row.n),
  }));

  centerCache = { at: Date.now(), centers };
  return centers;
};

/** Tâm của một phường. Null nếu phường chưa có toạ độ hợp lệ. */
export const getWardCenter = async (wardId: number): Promise<WardCenter | null> => {
  const centers = await getWardCenters();
  return centers.find((c) => c.ward_id === wardId) ?? null;
};

export interface DistrictCenter {
  /** Tên quận đúng chính tả. */
  name: string;
  lat: number;
  lng: number;
  ward_ids: number[];
  /** Số phường có toạ độ dùng để tính tâm. */
  ward_count: number;
}

/**
 * Tâm quận = trung bình tâm các phường thuộc quận (đúng như thiết kế).
 * Chấp nhận cả "Cầu Giấy" và "cau giay".
 */
export const getDistrictCenter = async (districtName: string): Promise<DistrictCenter | null> => {
  const key = normalizeText(districtName);
  const wardIds = DISTRICT_WARD_IDS[key];
  if (!wardIds || wardIds.length === 0) return null;

  const centers = await getWardCenters();
  const inDistrict = centers.filter((c) => wardIds.includes(c.ward_id));
  if (inDistrict.length === 0) return null;

  const lat = inDistrict.reduce((sum, c) => sum + c.lat, 0) / inDistrict.length;
  const lng = inDistrict.reduce((sum, c) => sum + c.lng, 0) / inDistrict.length;

  const display = DISTRICT_DISPLAY.find((d) => d.key === key);

  return {
    name: display?.name ?? districtName,
    lat,
    lng,
    ward_ids: wardIds,
    ward_count: inDistrict.length,
  };
};

/**
 * Ghép vị trí từ câu hỏi.
 * - Nêu rõ tên phường -> lọc cứng đúng phường đó.
 * - Nêu rõ "quận X"    -> lọc cứng trên toàn bộ phường thuộc quận đó.
 * - Chỉ nêu địa danh   -> KHÔNG lọc cứng (đã xử lý ở landmark hint).
 */
export const resolveLocation = async (maskedQuery: string): Promise<ResolvedLocation> => {
  const district = findDistrictMatch(maskedQuery);

  if (district) {
    // "quận Cầu Giấy" cũng khớp tên phường "Cầu Giấy". Chỉ thu hẹp về một
    // phường khi người dùng ghi rõ "phường/xã X", còn không thì lọc cả quận.
    const explicitWard = await findExplicitWardInText(maskedQuery);
    if (explicitWard) {
      return {
        ward_name: explicitWard.ward_name,
        ward_id: explicitWard.ward_id,
        district_name: district.district_name,
        ward_ids: [explicitWard.ward_id],
      };
    }

    return {
      ward_name: null,
      ward_id: null,
      district_name: district.district_name,
      ward_ids: district.ward_ids,
    };
  }

  const ward = await findWardInText(maskedQuery);
  if (ward) {
    return {
      ward_name: ward.ward_name,
      ward_id: ward.ward_id,
      district_name: null,
      ward_ids: [ward.ward_id],
    };
  }

  return { ward_name: null, ward_id: null, district_name: null, ward_ids: null };
};

/** Xoá cache (dùng cho test). */
export const __clearWardCache = () => {
  cache = null;
  centerCache = null;
};
