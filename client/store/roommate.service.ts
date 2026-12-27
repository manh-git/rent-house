import { API } from '@/store/authStore';

export interface RoommateFilter {
  preferred_gender?: string;
  minAge?: number;
  maxAge?: number;
  ward_id?: number;
  budget?: number;
  page?: number;
  limit?: number;
}

// Lấy danh sách yêu cầu tìm bạn cùng phòng
export const getListRoommateAPI = async (params: {
  index?: number;
  count?: number;
  preferred_gender?: string;
  min_age?: string | number;
  max_age?: string | number;
  budget?: string | number;
  habits?: string;
  ward_id?: string | number;
}) => {

  const filteredParams = Object.fromEntries(
    Object.entries(params).filter(([_, v]) => v !== '' && v !== undefined && v !== null)
  );
 
  const res = await API.get('/roommate/getlistpost', { params: filteredParams });
  return res.data;
};
// Tạo yêu cầu tìm bạn cùng phòng
export const createRoommateAPI = async (data: any) => {
  const res = await API.post('/roommate/rooms', data);
  return res.data;
};

// Lấy chi tiết một yêu cầu tìm bạn
export const getRoommateDetailAPI = async (requestId: number) => {
  const res = await API.get(`/roommate/getroom/${requestId}`);
  return res.data;
};

// Cập nhật yêu cầu tìm bạn
export const updateRoommateAPI = async (data: any) => {
  const res = await API.put('/roommate/rooms', data);
  return res.data;
};

// Xóa yêu cầu tìm bạn
export const deleteRoommateAPI = async (requestId: number) => {
  const res = await API.delete(`/roommate/rooms/${requestId}`);
  return res.data;
};

// ─────────────────────────────────────────────────────────────────────────────
// TÌM BẠN Ở GHÉP BẰNG NGỮ NGHĨA (lọc cứng + xếp hạng vector)
// ─────────────────────────────────────────────────────────────────────────────

export interface RoommateMatchHit {
  request_id: number;
  sender_id: number;
  full_name: string | null;
  avatar_url: string | null;
  title: string;
  gender: 'male' | 'female' | 'other' | null;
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
  /** Độ tương đồng ngữ nghĩa 0..1 (1 = giống nhất). Null khi fallback trigram. */
  similarity: number | null;
  lexical_score: number | null;
}

export interface RoommateMatchResponse {
  code: number;
  query: string;
  geo?: { center_name: string; radius_km: number } | null;
  university?: string | null;
  occupation_filter?: 'worker' | 'student' | null;
  filters: Record<string, any>;
  extraction: { source: string; notes: string[]; ward_ids: number[] | null; took_ms: number };
  meta: {
    total: number;
    vector_used: boolean;
    embedding_ms: number | null;
    db_ms: number;
    took_ms: number;
    relaxed: Array<{ field: string; from: string; to: string }>;
    warnings: string[];
    location_warning?: string | null;
    school_fallback?: boolean;
  };
  data: RoommateMatchHit[];
}

/**
 * Tìm bạn ở ghép bằng câu tiếng Việt tự nhiên.
 *
 * Ví dụ:
 *   matchRoommateProfilesAPI({ q: 'tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ' })
 *   matchRoommateProfilesAPI({ q: 'ở ghép quận Cầu Giấy', gender: 'male', budget_max: 3000000 })
 */
export const matchRoommateProfilesAPI = async (params: {
  q?: string;
  limit?: number;
  /** Giới tính của NGƯỜI ĐĂNG hồ sơ muốn tìm */
  gender?: 'male' | 'female' | 'other';
  /** Giới tính của CHÍNH BẠN — lọc hồ sơ chấp nhận giới tính này */
  me_gender?: 'male' | 'female' | 'other';
  budget_min?: number;
  budget_max?: number;
  age_min?: number;
  age_max?: number;
  ward_id?: number;
  exclude_user_id?: number;
}): Promise<RoommateMatchResponse> => {
  const filteredParams = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== '' && v !== undefined && v !== null),
  );

  const res = await API.get('/roommate-match', { params: filteredParams });
  return res.data;
};

/** Hồ sơ tương tự một hồ sơ đã có (dùng vector đã lưu, không cần câu hỏi). */
export const getSimilarRoommatesAPI = async (requestId: number, limit = 10) => {
  const res = await API.get(`/roommate-match/similar/${requestId}`, { params: { limit } });
  return res.data as { code: number; request_id: number; meta: any; data: RoommateMatchHit[] };
};

/** Trạng thái embedding service + tiến độ index hồ sơ. */
export const getRoommateMatchHealthAPI = async () => {
  const res = await API.get('/roommate-match/health');
  return res.data;
};
