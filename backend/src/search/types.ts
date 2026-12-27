/**
 * Kiểu dữ liệu dùng chung cho tìm kiếm hybrid (LLM filter + vector search + geo).
 */
import type { LandmarkHint, LandmarkKind } from './landmark-map.js';

export type { LandmarkHint, LandmarkKind };

/** Các tiện ích CÓ THẬT trong bảng RoomFeatures (whitelist cứng). */
export const AMENITY_KEYS = [
  'has_wifi',
  'has_air_con',
  'has_parking',
  'furnished',
  'has_balcony',
] as const;

export type AmenityKey = (typeof AMENITY_KEYS)[number];

/**
 * Ý định vị trí mà LLM/rules trả về.
 *
 * TUYỆT ĐỐI KHÔNG có toạ độ ở đây: LLM chỉ được trả tên địa điểm + bán kính,
 * toạ độ do `geo-resolver.ts` tra bảng.
 */
export interface LocationIntent {
  /** Tên địa điểm người dùng nhắc đến (chưa chuẩn hoá), null nếu không có. */
  text: string | null;
  /** Số km nếu người dùng nói rõ, null nếu không. */
  radius_km: number | null;
  /** 'radius' = lọc theo khoảng cách; 'ward' = lọc theo phường; 'none' = không lọc vị trí. */
  mode: 'radius' | 'ward' | 'none' | null;
}

/**
 * Bộ lọc có cấu trúc do LLM (hoặc bộ trích xuất rule-based) sinh ra.
 *
 * Nguyên tắc: CHỈ chứa trường ánh xạ được xuống cột trong DB.
 * Giá trị không chắc chắn => null (tuyệt đối không bịa).
 */
export interface SearchFilters {
  /** Giá thuê tối đa (VND/tháng), tính trên COALESCE(discount_price, original_price) */
  price_max: number | null;
  /** Giá thuê tối thiểu (VND/tháng) */
  price_min: number | null;
  /** Diện tích tối thiểu (m²) */
  area_min: number | null;
  /** Diện tích tối đa (m²) */
  area_max: number | null;
  /** Số phòng ngủ tối thiểu */
  bedrooms: number | null;
  /** Số phòng tắm/WC tối thiểu */
  bathrooms: number | null;
  /**
   * Tên phường/xã được nêu RÕ RÀNG trong câu hỏi.
   * Đây là bộ lọc CỨNG (WHERE). Ví dụ: "phường Bạch Mai".
   */
  ward_name: string | null;
  /**
   * Tên quận/huyện được nêu RÕ RÀNG ("quận Hai Bà Trưng").
   * Được expand thành danh sách phường -> lọc CỨNG.
   */
  district_name: string | null;
  /** Tiện ích lọc cứng (chỉ các key trong AMENITY_KEYS). */
  amenities: AmenityKey[];
  /** Loại tin (Posts.post_type), ví dụ "rent". */
  post_type: string | null;
  /**
   * Giới tính người thuê mà tin phải phù hợp ('male' | 'female').
   * null = không ràng buộc. Tin ghi rõ "chỉ/ưu tiên <giới tính khác>" sẽ bị loại.
   */
  gender: 'male' | 'female' | null;
  /** Phần ngữ nghĩa còn lại để đưa vào vector search. */
  semantic_query: string | null;
  /** Các cụm KHÔNG ánh xạ được xuống DB (gác xép, nuôi mèo...) — chỉ dùng cho hiển thị. */
  unmatched_terms: string[];
  /** Ý định vị trí (bán kính / phường) — không chứa toạ độ. */
  location: LocationIntent | null;
}

/** Bộ lọc sau khi resolve ward_name -> ward_id. */
export interface ResolvedFilters extends SearchFilters {
  ward_id: number | null;
  /** Danh sách ward_id dùng làm lọc CỨNG (từ phường hoặc quận). Null = không lọc vị trí. */
  ward_ids: number[] | null;
}

/** Loại tâm: địa danh tra bảng, tâm phường, hay tâm quận (trung bình các phường). */
export type GeoCenterKind = 'landmark' | 'ward' | 'district';

export interface GeoCenter {
  /** Tên hiển thị (đúng chính tả). */
  name: string;
  lat: number;
  lng: number;
  kind: GeoCenterKind;
  ward_name: string | null;
}

/** Nguồn toạ độ của một tin: chính xác hay tâm phường (có sai số ~0.5–1 km). */
export type GeoSource = 'exact' | 'ward_centroid';

/** Tâm + bán kính đã resolve — đầu vào cho bộ lọc SQL. */
export interface GeoFilter {
  lat: number;
  lng: number;
  radiusKm: number;
  /**
   * Chỉ dùng khi đã nới lỏng bước cuối: KHÔNG lọc theo bán kính nhưng vẫn
   * tính `distance_km` để UI hiển thị "cách X km".
   */
  soft?: boolean;
}

/** Kết quả resolve ý định vị trí. */
export interface ResolvedGeo {
  center: GeoCenter;
  radius_km: number;
  radius_source: 'explicit' | 'default';
  /** Chế độ áp dụng. Luôn là 'radius' khi có object này. */
  mode: 'radius';
  /** Cụm từ người dùng đã nói (để debug/hiển thị). */
  matched_text: string;
}

/** Cách bộ lọc được sinh ra. */
export type ExtractionSource = 'llm' | 'rules' | 'llm+correction';

export interface ExtractionResult {
  filters: SearchFilters;
  source: ExtractionSource;
  /** Thông tin debug: lỗi LLM, lý do fallback... */
  notes: string[];
  /** Gợi ý phường từ landmark ("gần Bách Khoa" -> Phường Bạch Mai). */
  landmark_hints: LandmarkHint[];
  /** ward_id dùng làm lọc cứng (từ phường hoặc quận đã resolve). Null = không lọc vị trí. */
  ward_ids: number[] | null;
  /** Tâm + bán kính đã resolve từ bảng tra. Null = không lọc theo khoảng cách. */
  geo: ResolvedGeo | null;
  /** Chế độ vị trí cuối cùng: bán kính, phường, hay không lọc. */
  geo_mode: 'radius' | 'ward' | 'none';
  /** Câu chỉ hỏi vị trí, không có mô tả tự do -> tăng trọng số khoảng cách khi xếp hạng. */
  location_only: boolean;
  took_ms: number;
}

export interface SearchHit {
  post_id: number;
  title: string | null;
  price: number | null;
  ward_name: string | null;
  address_detail: string | null;
  area_size: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  has_ai_images: boolean;
  thumbnail: string | null;
  /** Độ tương đồng ngữ nghĩa 0..1 (1 = giống nhất). Null nếu chạy lexical fallback. */
  similarity: number | null;
  /** Điểm lexical (trigram) khi không có vector. */
  lexical_score: number | null;
  /** Khoảng cách tới tâm đã chọn (km). Null khi tìm theo phường. */
  distance_km: number | null;
  /** Chuỗi hiển thị: "850 m" / "1,2 km". */
  distance_text: string | null;
  /** Như `distance_text` nhưng thêm "khoảng" khi toạ độ là tâm phường (có sai số). */
  distance_display: string | null;
  /** Toạ độ của tin là chính xác hay tâm phường (có sai số). */
  geo_source: GeoSource | null;
}

export interface RelaxationInfo {
  /** Đã nới điều kiện gì. */
  field: 'price_max' | 'area_min' | 'bedrooms' | 'amenities' | 'gender' | 'ward_id' | 'radius_km';
  from: string;
  to: string;
}

export interface SearchMeta {
  total: number;
  vector_used: boolean;
  embedding_ms: number | null;
  db_ms: number;
  took_ms: number;
  /** Các bước nới lỏng đã áp dụng khi kết quả rỗng. */
  relaxed: RelaxationInfo[];
  /** Nguồn sinh bộ lọc. */
  extracted_by: ExtractionSource;
  /** Cảnh báo cho người dùng/debug. */
  warnings: string[];
}
