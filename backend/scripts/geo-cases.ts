/**
 * Bộ 15 câu hỏi GẮN NHÃN GEO dùng chung cho:
 *   - scripts/test-search.ts      (kiểm tra trích xuất)
 *   - scripts/test-geo-search.ts  (kiểm tra thêm bất biến distance_km <= radius_km)
 *   - tools/verify_geo_search.py  (kiểm tra độc lập qua API + SQL)
 *
 * Mỗi dòng là một "hợp đồng": parser PHẢI cho ra đúng mode / bán kính / tâm.
 * Bộ này chạy rule-based (useLlm=false) để kết quả tất định.
 */
import type { AmenityKey } from '../src/search/types.js';

export interface GeoCase {
  q: string;
  mode: 'radius' | 'ward' | 'none';
  radius_km: number | null;
  radius_source: 'explicit' | 'default' | null;
  /** Tên tâm mong đợi (so khớp không dấu, chứa chuỗi này). */
  center_includes: string | null;
  price_max?: number | null;
  area_min?: number | null;
  amenities?: AmenityKey[];
  unmatched?: boolean;
  ward_name?: string | null;
  note?: string;
}

export const GEO_CASES: GeoCase[] = [
  {
    q: 'phòng gần Bách Khoa dưới 3 triệu',
    mode: 'radius',
    radius_km: 3,
    radius_source: 'default',
    center_includes: 'Bách Khoa',
    price_max: 3_000_000,
    note: 'bán kính mặc định 3 km',
  },
  {
    q: 'cách RMIT 500m',
    mode: 'radius',
    radius_km: 0.5,
    radius_source: 'explicit',
    center_includes: 'RMIT',
    note: 'm sau "cách" là khoảng cách',
  },
  {
    q: '3-5km quanh Mỹ Đình',
    mode: 'radius',
    radius_km: 5,
    radius_source: 'explicit',
    center_includes: 'Mỹ Đình',
    note: 'khoảng bán kính -> lấy cận trên',
  },
  {
    q: 'phòng 25m2 gần Bách Khoa',
    mode: 'radius',
    radius_km: 3,
    radius_source: 'default',
    center_includes: 'Bách Khoa',
    area_min: 25,
    note: '25m2 là diện tích, không phải bán kính',
  },
  {
    q: 'phòng 30m cách Bách Khoa 2km',
    mode: 'radius',
    radius_km: 2,
    radius_source: 'explicit',
    center_includes: 'Bách Khoa',
    note: '30m là diện tích, 2km mới là bán kính',
  },
  {
    q: 'phòng ở Cầu Giấy',
    mode: 'ward',
    radius_km: null,
    radius_source: null,
    center_includes: null,
    ward_name: 'Phường Cầu Giấy',
    note: 'không có từ khoá khoảng cách -> chế độ phường',
  },
  {
    q: 'gần địa danh không có trong bảng',
    mode: 'none',
    radius_km: null,
    radius_source: null,
    center_includes: null,
    unmatched: true,
    note: 'địa danh lạ -> không lọc bán kính, báo unmatched',
  },
  {
    q: 'bán kính 1km quanh Hồ Gươm',
    mode: 'radius',
    radius_km: 1,
    radius_source: 'explicit',
    center_includes: 'Hồ Gươm',
  },
  {
    q: 'phòng trong vòng 2 km quanh Keangnam',
    mode: 'radius',
    radius_km: 2,
    radius_source: 'explicit',
    center_includes: 'Keangnam',
  },
  {
    q: 'phòng gần đại học Bách Khoa cho sinh viên',
    mode: 'radius',
    radius_km: 3,
    radius_source: 'default',
    center_includes: 'Bách Khoa',
  },
  {
    q: 'phòng quanh chợ Hôm 1,5km',
    mode: 'radius',
    radius_km: 1.5,
    radius_source: 'explicit',
    center_includes: 'Chợ Hôm',
  },
  {
    q: 'phòng cách bến xe Giáp Bát 3km',
    mode: 'radius',
    radius_km: 3,
    radius_source: 'explicit',
    center_includes: 'Giáp Bát',
  },
  {
    q: 'phòng gần Hồ Tây dưới 5 triệu',
    mode: 'radius',
    radius_km: 3,
    radius_source: 'default',
    center_includes: 'Hồ Tây',
    price_max: 5_000_000,
  },
  {
    q: 'phòng gần Times City 2km có wifi',
    mode: 'radius',
    radius_km: 2,
    radius_source: 'explicit',
    center_includes: 'Times City',
    amenities: ['has_wifi'],
  },
  {
    q: 'phòng ở quận Cầu Giấy',
    mode: 'ward',
    radius_km: null,
    radius_source: null,
    center_includes: null,
    note: 'quận -> chế độ phường (lọc theo ward_ids), không bán kính',
  },
];
