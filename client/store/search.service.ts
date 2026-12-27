/**
 * Client cho endpoint tìm kiếm hybrid `GET /search`.
 *
 * Backend trích xuất bộ lọc từ câu tiếng Việt (giá, diện tích, tiện ích,
 * địa danh), resolve bán kính từ BẢNG TRA (không để LLM bịa toạ độ),
 * rồi trả kèm `distance_km` / `distance_display` cho từng tin.
 */
import { API } from '@/store/authStore';

export type GeoSource = 'exact' | 'ward_centroid';
export type GeoCenterKind = 'landmark' | 'ward' | 'district';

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
  /** Độ tương đồng ngữ nghĩa 0..1. Null khi xếp hạng bằng trigram. */
  similarity: number | null;
  lexical_score: number | null;
  /** Khoảng cách tới tâm (km). Null khi tìm theo phường/không vị trí. */
  distance_km: number | null;
  /** "850 m" / "1,2 km" */
  distance_text: string | null;
  /** Như distance_text nhưng có "khoảng" nếu toạ độ là tâm phường. */
  distance_display: string | null;
  geo_source: GeoSource | null;
}

export interface SearchGeo {
  mode: 'radius' | 'ward' | 'none';
  center: {
    name: string;
    lat: number;
    lng: number;
    kind: GeoCenterKind;
    ward_name: string | null;
  } | null;
  radius_km: number | null;
  radius_source: 'explicit' | 'default' | null;
  distance_weight: number | null;
  relaxed: { field: string; from: string; to: string }[];
}

export interface SearchFilters {
  price_max: number | null;
  price_min: number | null;
  area_min: number | null;
  area_max: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  ward_name: string | null;
  district_name: string | null;
  amenities: string[];
  post_type: string | null;
  semantic_query: string | null;
  unmatched_terms: string[];
  location: { text: string | null; radius_km: number | null; mode: string | null } | null;
}

export interface SearchResponse {
  code: number;
  query: string;
  filters: SearchFilters;
  geo: SearchGeo;
  extraction: {
    source: 'llm' | 'rules' | 'llm+correction';
    notes: string[];
    landmark_hints: {
      matched_term: string;
      name: string;
      kind: string;
      lat: number;
      lng: number;
      ward_id: number;
      ward_name: string;
      confidence: number;
    }[];
    ward_ids: number[] | null;
    location_only: boolean;
    took_ms: number;
  };
  meta: {
    total: number;
    limit: number;
    offset: number;
    vector_used: boolean;
    embedding_ms: number | null;
    db_ms: number;
    took_ms: number;
    relaxed: { field: string; from: string; to: string }[];
    warnings: string[];
  };
  data: SearchHit[];
}

export interface SearchRoomsParams {
  q: string;
  limit?: number;
  offset?: number;
  /** Các bộ lọc tường minh từ UI (gộp với kết quả trích xuất, lấy điều kiện chặt hơn). */
  price_max?: number;
  price_min?: number;
  area_min?: number;
  area_max?: number;
  bedrooms?: number;
  bathrooms?: number;
  has_wifi?: boolean;
  has_air_con?: boolean;
  has_parking?: boolean;
  furnished?: boolean;
  has_balcony?: boolean;
}

/** Bỏ các tham số rỗng để URL gọn và không vô tình lọc. */
const compact = (params: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(params).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );

export const searchRoomsAPI = async (params: SearchRoomsParams): Promise<SearchResponse> => {
  const res = await API.get('/search', {
    params: compact({
      q: params.q,
      limit: params.limit,
      offset: params.offset,
      price_max: params.price_max,
      price_min: params.price_min,
      area_min: params.area_min,
      area_max: params.area_max,
      bedrooms: params.bedrooms,
      bathrooms: params.bathrooms,
      has_wifi: params.has_wifi ? 'true' : undefined,
      has_air_con: params.has_air_con ? 'true' : undefined,
      has_parking: params.has_parking ? 'true' : undefined,
      furnished: params.furnished ? 'true' : undefined,
      has_balcony: params.has_balcony ? 'true' : undefined,
    }),
  });

  return res.data as SearchResponse;
};

/** Trạng thái LLM / embedding service (dùng cho trang debug nếu cần). */
export const getSearchHealthAPI = async () => {
  const res = await API.get('/search/health');
  return res.data;
};
