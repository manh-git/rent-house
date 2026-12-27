/**
 * Zod schema cho bộ lọc do LLM trả về.
 *
 * Mục đích: LLM có thể trả JSON sai/bịa trường => luôn validate trước khi dùng.
 * - Chỉ các trường trong whitelist được chấp nhận (zod object mặc định strip unknown keys).
 * - Số được kẹp về khoảng hợp lý để tránh LLM trả 3 (nghĩa là 3 đồng) hay 3e12.
 * - `null` được phép cho mọi trường: nghĩa là "không trích xuất được".
 */
import { z } from 'zod';
import { AMENITY_KEYS, type AmenityKey, type SearchFilters } from './types.js';

/** Giá thuê hợp lý: 100.000đ .. 500.000.000đ / tháng. */
export const PRICE_MIN_SANE = 100_000;
export const PRICE_MAX_SANE = 500_000_000;
/** Diện tích hợp lý: 5m² .. 1000m². */
export const AREA_MIN_SANE = 5;
export const AREA_MAX_SANE = 1000;
/** Số phòng hợp lý. */
export const ROOM_MIN_SANE = 1;
export const ROOM_MAX_SANE = 20;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Số "mềm": chấp nhận number hoặc string số ("3000000", "3.5").
 * Trả null nếu không parse được hoặc không hữu hạn.
 */
const softNumber = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((raw) => {
    if (raw === null) return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  });

const softInt = z
  .union([z.number(), z.string()])
  .nullable()
  .transform((raw) => {
    if (raw === null) return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? Math.round(n) : null;
  });

const softString = z
  .union([z.string(), z.null()])
  .transform((raw) => {
    if (raw === null) return null;
    const s = raw.trim();
    return s.length > 0 ? s : null;
  });

/**
 * Giới tính người thuê mà LLM trích được.
 * Chỉ chấp nhận 'male' | 'female'; mọi giá trị khác (kể cả 'any') -> null.
 */
const softGender = z
  .union([z.string(), z.null()])
  .optional()
  .transform((raw): 'male' | 'female' | null => {
    const s = (raw ?? '').trim().toLowerCase();
    if (s === 'male' || s === 'nam') return 'male';
    if (s === 'female' || s === 'nu' || s === 'nữ') return 'female';
    return null;
  });

/**
 * Ý định vị trí do LLM trả về.
 *
 * Schema CỐ Ý không có `latitude`/`longitude`: toạ độ do code tra bảng.
 * Model hay "bịa" toạ độ nghe rất hợp lý nhưng lệch vài km.
 */
const locationField = z
  .object({
    text: softString,
    radius_km: softNumber,
    mode: z.union([z.string(), z.null()]),
  })
  .nullable()
  .optional()
  .transform((raw) => {
    if (!raw) return null;

    const text = raw.text;
    const radius =
      raw.radius_km === null || !Number.isFinite(raw.radius_km)
        ? null
        : Math.min(Math.max(Math.round(raw.radius_km * 100) / 100, 0.3), 10);

    const modeRaw = (raw.mode ?? '').trim().toLowerCase();
    const mode =
      modeRaw === 'radius' || modeRaw === 'ward' || modeRaw === 'none'
        ? (modeRaw as 'radius' | 'ward' | 'none')
        : null;

    if (!text && radius === null && mode === null) return null;
    return { text, radius_km: radius, mode };
  });

/**
 * Schema "thô" — đúng những gì ta yêu cầu LLM trả về.
 * Dùng luôn để sinh JSON Schema gửi cho API (xem `buildJsonSchema`).
 */
export const rawFilterSchema = z.object({
  price_max: softNumber,
  price_min: softNumber,
  area_min: softNumber,
  area_max: softNumber,
  bedrooms: softInt,
  bathrooms: softInt,
  ward_name: softString,
  district_name: softString,
  amenities: z
    .array(z.string())
    .nullable()
    .transform((raw) => raw ?? []),
  post_type: softString,
  gender: softGender,
  semantic_query: softString,
  unmatched_terms: z
    .array(z.string())
    .nullable()
    .transform((raw) => raw ?? []),
  location: locationField,
});

export type RawFilterPayload = z.input<typeof rawFilterSchema>;

/**
 * Hậu xử lý sau khi zod parse:
 * - Kẹp số về khoảng hợp lý
 * - Lọc amenities theo whitelist
 * - Đảm bảo price_min <= price_max
 */
export const normalizeFilters = (
  parsed: z.output<typeof rawFilterSchema>,
  fallbackSemantic: string,
): SearchFilters => {
  const allowed = new Set<string>(AMENITY_KEYS);

  let priceMax = parsed.price_max === null ? null : clamp(Math.round(parsed.price_max), PRICE_MIN_SANE, PRICE_MAX_SANE);
  let priceMin = parsed.price_min === null ? null : clamp(Math.round(parsed.price_min), PRICE_MIN_SANE, PRICE_MAX_SANE);

  // LLM đôi khi đảo min/max
  if (priceMin !== null && priceMax !== null && priceMin > priceMax) {
    [priceMin, priceMax] = [priceMax, priceMin];
  }

  let areaMin = parsed.area_min === null ? null : clamp(parsed.area_min, AREA_MIN_SANE, AREA_MAX_SANE);
  let areaMax = parsed.area_max === null ? null : clamp(parsed.area_max, AREA_MIN_SANE, AREA_MAX_SANE);
  if (areaMin !== null && areaMax !== null && areaMin > areaMax) {
    [areaMin, areaMax] = [areaMax, areaMin];
  }

  const bedrooms =
    parsed.bedrooms === null ? null : clamp(parsed.bedrooms, ROOM_MIN_SANE, ROOM_MAX_SANE);
  const bathrooms =
    parsed.bathrooms === null ? null : clamp(parsed.bathrooms, ROOM_MIN_SANE, ROOM_MAX_SANE);

  const amenities = Array.from(
    new Set(parsed.amenities.map((a) => a.trim()).filter((a) => allowed.has(a))),
  ) as AmenityKey[];

  const unmatched = Array.from(
    new Set(
      parsed.unmatched_terms
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && t.length <= 60),
    ),
  ).slice(0, 10);

  const semantic = parsed.semantic_query?.trim();

  return {
    price_max: priceMax,
    price_min: priceMin,
    area_min: areaMin,
    area_max: areaMax,
    bedrooms,
    bathrooms,
    ward_name: parsed.ward_name,
    district_name: parsed.district_name,
    amenities,
    post_type: parsed.post_type,
    gender: parsed.gender,
    semantic_query: semantic && semantic.length > 0 ? semantic : fallbackSemantic,
    unmatched_terms: unmatched,
    location: parsed.location,
  };
};

/**
 * JSON Schema gửi kèm `response_format` cho LLM (structured output).
 *
 * Cố ý khai báo `additionalProperties: false` + `required` đầy đủ để buộc
 * model trả đúng hình dạng, không thêm trường lạ.
 */
export const buildJsonSchema = (wardNames: string[], districtNames: string[] = []) => ({
  type: 'object',
  additionalProperties: false,
  required: [
    'price_max',
    'price_min',
    'area_min',
    'area_max',
    'bedrooms',
    'bathrooms',
    'ward_name',
    'district_name',
    'amenities',
    'post_type',
    'gender',
    'semantic_query',
    'unmatched_terms',
    'location',
  ],
  properties: {
    price_max: {
      type: ['number', 'null'],
      description: 'Giá thuê tối đa, đơn vị VND/tháng. Ví dụ "3 triệu" => 3000000. Không chắc thì null.',
    },
    price_min: {
      type: ['number', 'null'],
      description:
        'Giá thuê tối thiểu, đơn vị VND/tháng. Ví dụ "từ 5 triệu đến 10 triệu" => 5000000. Không chắc thì null.',
    },
    area_min: {
      type: ['number', 'null'],
      description:
        'Diện tích tối thiểu, m2. Ví dụ "từ 20m2" => 20; "từ 10m2 đến 30m2" => 10. Không chắc thì null.',
    },
    area_max: {
      type: ['number', 'null'],
      description:
        'Diện tích tối đa, m2. Ví dụ "10m2 - 30m2" => 30. Không chắc thì null.',
    },
    bedrooms: {
      type: ['integer', 'null'],
      description: 'Số phòng ngủ tối thiểu. Không chắc thì null.',
    },
    bathrooms: {
      type: ['integer', 'null'],
      description: 'Số phòng tắm/WC tối thiểu. Không chắc thì null.',
    },
    ward_name: {
      type: ['string', 'null'],
      enum: [...wardNames, null],
      description:
        'Tên phường/xã được nêu RÕ RÀNG trong câu. PHẢI nằm đúng trong danh sách cho trước. ' +
        'Nếu người dùng chỉ nói "gần X" (địa danh, trường học) thì để null và ghi vào semantic_query.',
    },
    district_name: {
      type: ['string', 'null'],
      enum: [...districtNames, null],
      description:
        'Tên quận/huyện được nêu RÕ RÀNG trong câu ("quận Hai Bà Trưng"). ' +
        'PHẢI nằm đúng trong danh sách cho trước. Nếu không chắc thì null.',
    },
    amenities: {
      type: 'array',
      description:
        'Chỉ dùng các giá trị: has_wifi (wifi/mạng), has_air_con (điều hoà/máy lạnh), ' +
        'has_parking (chỗ để xe/gửi xe), furnished (nội thất), has_balcony (ban công). ' +
        'Tiện ích khác như gác xép, nuôi mèo thì KHÔNG đưa vào đây mà ghi vào unmatched_terms.',
      items: {
        type: 'string',
        enum: [...AMENITY_KEYS],
      },
    },
    post_type: {
      type: ['string', 'null'],
      description: 'Loại tin. Chỉ dùng "rent" nếu người dùng muốn thuê. Không chắc thì null.',
    },
    gender: {
      type: ['string', 'null'],
      enum: ['male', 'female', null],
      description:
        'Giới tính người thuê mà người dùng yêu cầu rõ ràng: "phòng cho nam"/"nam ở ghép" => male; ' +
        '"phòng cho nữ"/"ưu tiên nữ" => female. Không nhắc tới hoặc "nam nữ đều được" thì null. ' +
        'Khi đã trả ở đây thì KHÔNG đưa cụm giới tính vào unmatched_terms.',
    },
    semantic_query: {
      type: ['string', 'null'],
      description:
        'Phần mô tả tự do còn lại để tìm kiếm ngữ nghĩa (vị trí tương đối, đặc điểm, đối tượng phù hợp). ' +
        'Ví dụ "phòng gần Đại học Bách Khoa cho sinh viên". Không có thì null.',
    },
    unmatched_terms: {
      type: 'array',
      description:
        'Các yêu cầu KHÔNG có cột tương ứng trong DB (gác xép, nuôi mèo, yên tĩnh, gần chợ...).',
      items: { type: 'string' },
    },
    location: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['text', 'radius_km', 'mode'],
      description:
        'Ý định vị trí. TUYỆT ĐỐI KHÔNG trả toạ độ (latitude/longitude) — chỉ trả TÊN địa điểm.',
      properties: {
        text: {
          type: ['string', 'null'],
          description:
            'Tên địa điểm người dùng nhắc tới, giữ nguyên cách gọi (vd "Bách Khoa", "quận Cầu Giấy"). ' +
            'Không có địa điểm cụ thể thì null. KHÔNG bịa địa danh không xuất hiện trong câu.',
        },
        radius_km: {
          type: ['number', 'null'],
          description:
            'Số km nếu người dùng nói RÕ ("2km", "500m" => 0.5, "3-5km" => 5). Không nói thì null.',
        },
        mode: {
          type: ['string', 'null'],
          enum: ['radius', 'ward', 'none', null],
          description:
            'radius CHỈ khi có từ chỉ khoảng cách (gần, quanh, xung quanh, lân cận, cách, bán kính, trong vòng) ' +
            'hoặc có số km. Nêu đúng tên phường/xã thì "ward". Không nhắc vị trí thì "none".',
        },
      },
    },
  },
});
