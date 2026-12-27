/**
 * Kiểu dữ liệu cho tính năng TÌM BẠN Ở GHÉP bằng ngữ nghĩa.
 *
 * Kiến trúc giống tìm kiếm phòng trọ:
 *   1. Trích xuất bộ lọc CỨNG từ câu tiếng Việt (giới tính, ngân sách, khu vực, tuổi).
 *   2. Lọc SQL theo các trường đó.
 *   3. Xếp hạng phần còn lại bằng cosine similarity trên embedding hồ sơ.
 */

/** Giới tính chuẩn hoá dùng trong DB và API. */
export const GENDERS = ['male', 'female', 'other'] as const;
export type Gender = (typeof GENDERS)[number];

/** Giá trị "không quan trọng" cho preferred_gender. */
export const ANY_GENDER = 'any';

/** Nhãn hiển thị tiếng Việt. */
export const GENDER_LABEL: Record<string, string> = {
  male: 'Nam',
  female: 'Nữ',
  other: 'Khác',
  any: 'Không yêu cầu',
};

/**
 * Bộ lọc CỨNG cho hồ sơ tìm bạn ở ghép.
 * Nguyên tắc: chỉ chứa trường ánh xạ được xuống cột trong DB.
 */
export interface RoommateFilters {
  /** Giới tính của NGƯỜI ĐĂNG hồ sơ (cột RoommateRequests.gender). */
  gender: Gender | null;
  /**
   * Giới tính mà người đăng CHẤP NHẬN ở ghép.
   * Khi người tìm kiếm cho biết giới tính của mình (`me_gender`),
   * hồ sơ phải chấp nhận giới tính đó.
   */
  accepts_gender: Gender | null;
  /** Ngân sách tối đa (VND/tháng) của hồ sơ. */
  budget_max: number | null;
  /** Ngân sách tối thiểu (VND/tháng) của hồ sơ. */
  budget_min: number | null;
  budget_min_exclusive?: boolean;
  /** Tuổi hồ sơ tối thiểu. */
  age_min: number | null;
  /** Tuổi hồ sơ tối đa. */
  age_max: number | null;
  /** Tên phường/xã được nêu rõ. */
  ward_name: string | null;
  /** Tên quận/huyện được nêu rõ. */
  district_name: string | null;
  /** Phần ngữ nghĩa còn lại để xếp hạng vector. */
  semantic_query: string | null;
  /** Cụm không ánh xạ được xuống DB (thú cưng, hút thuốc, giờ giấc...). */
  unmatched_terms: string[];
}

/** Bộ lọc sau khi resolve ward_name/district -> ward_ids. */
export interface ResolvedRoommateFilters extends RoommateFilters {
  ward_id: number | null;
  ward_ids: number[] | null;
}

export interface ExtractionResult {
  filters: RoommateFilters;
  studentOnly: boolean;
  workerOnly: boolean;
  university: {
    name: string;
    aliases: string[];
    nearbyWardIds: number[];
    radiusKm: number;
  } | null;
  geo: { center_name: string; radius_km: number } | null;
  radiusRequested: boolean;
  locationWarning: string | null;
  /** ward_id dùng làm lọc cứng (từ phường hoặc quận đã resolve). */
  ward_ids: number[] | null;
  /** Thông tin debug: rule nào đã khớp. */
  notes: string[];
  took_ms: number;
}

export interface RoommateHit {
  request_id: number;
  sender_id: number;
  full_name: string | null;
  avatar_url: string | null;
  title: string;
  gender: string | null;
  preferred_gender: string | null;
  age: number | null;
  min_age: number | null;
  max_age: number | null;
  occupation: string | null;
  budget: number | null;
  habits: string | null;
  ward_id: number | null;
  ward_name: string | null;
  move_in_date: string | null;
  created_at: string;
  /** Độ tương đồng ngữ nghĩa 0..1 (1 = giống nhất). Null khi fallback lexical. */
  similarity: number | null;
  /** Điểm lexical (trigram) khi không có vector. */
  lexical_score: number | null;
}

export interface RelaxationInfo {
  field: 'budget_max' | 'age' | 'ward_id';
  from: string;
  to: string;
}

export interface MatchMeta {
  school_fallback?: boolean;
  total: number;
  vector_used: boolean;
  embedding_ms: number | null;
  db_ms: number;
  took_ms: number;
  relaxed: RelaxationInfo[];
  warnings: string[];
}
